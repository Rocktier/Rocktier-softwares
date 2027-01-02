//! Rocktier Table 的纯逻辑引擎：源准备（mmap / 编码转码缓存）、RFC 4180 记录解析、
//! 稀疏锚点索引、行读取、查找、CSV/TSV/XLSX 导出与离线样本生成。
//!
//! 刻意不依赖 Tauri：便于 `cargo test` 直接覆盖，也便于未来复用到其他入口。
//! 所有导出与读取都按字节切片进行，不把整张表读进内存。

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

use calamine::{Data, Reader};
use rust_xlsxwriter::{Color, ExcelDateTime, Format, Workbook, Worksheet};
use sheet_rescue::protect::{has_precision_risk, is_plain_number, protection_reason};

/// 免费预览的数据行数上限。
pub const FREE_ROW_LIMIT: u64 = 10_000;
/// 稀疏索引锚点间距（数据行）。
pub const ANCHOR_STRIDE: u64 = 1_000;
/// 首屏同步解析的数据行数。
pub const HEAD_ROWS: usize = 200;
/// 后台扫描每批处理的字节数。
pub const SCAN_CHUNK_BYTES: usize = 4 * 1024 * 1024;
/// Try Sample 生成的数据行数。
pub const SAMPLE_ROWS: u64 = 100_000;

// ── 源文件与转码缓存 ────────────────────────────────────────────────

pub enum Backing {
    Owned(Vec<u8>),
    Mmap(memmap2::Mmap),
}

/// 已准备好的 UTF-8 字节源。`skip` 跳过 UTF-8 BOM；非 UTF-8 源已转码到应用缓存目录的
/// 临时文件并 mmap，Drop 时先释放映射再删临时文件（Windows 上映射未释放删不掉）。
pub struct Source {
    backing: Backing,
    skip: usize,
    pub encoding: String,
    pub delimiter: u8,
    pub size: u64,
    temp_path: Option<PathBuf>,
    /// 已准备好的 UTF-8 文件路径，供 macOS 后台扫描按 4MB 分块 File::read（避免 mmap 全片驻留）。
    scan_path: Option<PathBuf>,
}

impl Source {
    pub fn data(&self) -> &[u8] {
        match &self.backing {
            Backing::Owned(bytes) => &bytes[self.skip..],
            Backing::Mmap(map) => &map[self.skip..],
        }
    }

    pub fn from_owned(bytes: Vec<u8>, encoding: &str, delimiter: u8) -> Self {
        let size = bytes.len() as u64;
        Source {
            backing: Backing::Owned(bytes),
            skip: 0,
            encoding: encoding.to_string(),
            delimiter,
            size,
            temp_path: None,
            scan_path: None,
        }
    }

    /// 顺序后台扫描前提示内核读后可回收页，避免 1GB 映射把工作集堆满。
    #[cfg(unix)]
    pub fn hint_sequential(&self) {
        if let Backing::Mmap(map) = &self.backing {
            let _ = map.advise(memmap2::Advice::Sequential);
        }
    }

    #[cfg(not(unix))]
    pub fn hint_sequential(&self) {}

    #[cfg(unix)]
    pub fn hint_normal(&self) {
        if let Backing::Mmap(map) = &self.backing {
            let _ = map.advise(memmap2::Advice::Normal);
        }
    }

    #[cfg(not(unix))]
    pub fn hint_normal(&self) {}

    /// 扫描推进后释放已读页：Unix 对已扫前缀 `madvise(MADV_DONTNEED)`，Windows 主动修剪工作集。
    #[cfg(unix)]
    pub fn release_scanned_prefix(&self, end: usize) {
        const PAGE: usize = 4096;
        if let Backing::Mmap(map) = &self.backing {
            let len = end / PAGE * PAGE;
            if len > 0 && len <= map.len() {
                advise_dontneed(map.as_ptr(), len);
            }
        }
    }

    #[cfg(not(any(unix, windows)))]
    pub fn release_scanned_prefix(&self, _end: usize) {}

    /// 扫描推进后释放已读页：Unix 对已扫前缀 `madvise(MADV_DONTNEED)`，Windows 主动修剪工作集。
    #[cfg(windows)]
    pub fn release_scanned_prefix(&self, _end: usize) {
        if matches!(self.backing, Backing::Mmap(_)) {
            windows_memory::empty_working_set();
        }
    }
}

impl Source {
    /// 后台续扫一批。macOS 上改用固定 4MB 的 `File::read` 分块读已准备好的 UTF-8 文件，
    /// 避免 1GB `mmap` 扫描时文件页全部计入 RSS；其他平台保持原有 mmap 切片扫描。
    #[allow(clippy::too_many_arguments)]
    pub fn scan_chunk(
        &self,
        header_len: usize,
        limit: Option<u64>,
        start_offset: usize,
        start_row: u64,
        start_columns: usize,
        start_warnings: u64,
        max_bytes: usize,
    ) -> Result<(ScanChunk, Vec<Anchor>), String> {
        #[cfg(target_os = "macos")]
        if let Some(path) = self.scan_path.as_deref() {
            return scan_chunk_streaming(
                path,
                self.skip,
                self.delimiter,
                header_len,
                limit,
                start_offset,
                start_row,
                start_columns,
                start_warnings,
                max_bytes,
            );
        }
        #[cfg(not(target_os = "macos"))]
        let _ = &self.scan_path;
        Ok(scan_chunk(
            self.data(),
            self.delimiter,
            header_len,
            limit,
            start_offset,
            start_row,
            start_columns,
            start_warnings,
            max_bytes,
        ))
    }

    /// 列统计入口：macOS 有已准备好的文件路径时走 4MB 分块 `File::read` 流式扫描，
    /// 避免把 1GB mmap 全片计入 RSS；其他平台直接切片扫描。
    pub fn profile_column(
        &self,
        column: usize,
        row_limit: Option<u64>,
        is_cancelled: &dyn Fn() -> bool,
        on_progress: &dyn Fn(u64),
    ) -> Result<ColumnProfile, String> {
        #[cfg(target_os = "macos")]
        if let Some(path) = self.scan_path.as_deref() {
            return profile_column_streaming(
                path,
                self.skip,
                self.delimiter,
                column,
                row_limit,
                is_cancelled,
                on_progress,
            );
        }
        Ok(crate::engine::profile_column_bytes(
            self.data(),
            self.delimiter,
            column,
            row_limit,
            is_cancelled,
            on_progress,
        ))
    }
}

#[cfg(any(
    target_os = "linux",
    target_os = "android",
    target_os = "macos",
    target_os = "ios",
    target_os = "freebsd"
))]
fn advise_dontneed(ptr: *const u8, len: usize) {
    const MADV_DONTNEED: i32 = 4;

    #[link(name = "c")]
    extern "C" {
        fn madvise(addr: *mut std::ffi::c_void, len: usize, advice: i32) -> i32;
    }

    // SAFETY: 调用方传入只读 mmap 的页对齐前缀；丢弃后再次访问只会从源文件重新缺页读入。
    unsafe {
        let _ = madvise(ptr as *mut std::ffi::c_void, len, MADV_DONTNEED);
    }
}

#[cfg(all(
    unix,
    not(any(
        target_os = "linux",
        target_os = "android",
        target_os = "macos",
        target_os = "ios",
        target_os = "freebsd"
    ))
))]
fn advise_dontneed(_ptr: *const u8, _len: usize) {}

#[cfg(windows)]
mod windows_memory {
    use std::ffi::c_void;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn K32EmptyWorkingSet(process: *mut c_void) -> i32;
    }

    pub fn empty_working_set() {
        // SAFETY: pseudo handle always refers to the current process; failure is non-fatal.
        unsafe {
            let _ = K32EmptyWorkingSet(GetCurrentProcess());
        }
    }
}

/// 计划在 M3 才支持导入的格式，M2 阶段直接返回明确错误而不是尝试解析。
pub fn blocked_format(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(ext.as_str(), "xlsb" | "ods" | "json" | "jsonl")
}

impl Drop for Source {
    fn drop(&mut self) {
        self.backing = Backing::Owned(Vec::new());
        if let Some(path) = self.temp_path.take() {
            let _ = fs::remove_file(path);
        }
    }
}

fn delimiter_hint(path: &Path) -> Option<u8> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())?;
    match ext.as_str() {
        "tsv" | "tab" => Some(b'\t'),
        "csv" => Some(b','),
        _ => None,
    }
}

fn looks_like_utf8(bytes: &[u8], whole: bool) -> bool {
    match std::str::from_utf8(bytes) {
        Ok(_) => true,
        Err(e) => !whole && e.error_len().is_none(),
    }
}

/// 准备源文件：UTF-8（含 BOM）直接 mmap；UTF-16 BOM / 非 UTF-8 通过 `encoding_rs`
/// 流式转码到 `<cache_dir>/job-<job>.utf8` 后再 mmap；强制编码优先于 BOM。
pub fn prepare_source(
    path: &Path,
    forced_encoding: Option<&str>,
    forced_delimiter: Option<u8>,
    cache_dir: &Path,
    job: u64,
) -> Result<Source, String> {
    let file_size = fs::metadata(path)
        .map_err(|e| format!("IO_ERROR: {e}"))?
        .len();
    if file_size == 0 {
        return Err("EMPTY_FILE".to_string());
    }

    let forced = forced_encoding
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"));

    if let Some(label) = forced {
        let enc = encoding_rs::Encoding::for_label(label.as_bytes())
            .ok_or_else(|| "INVALID_ENCODING".to_string())?;
        if enc == encoding_rs::UTF_8 {
            let file = File::open(path).map_err(|e| format!("IO_ERROR: {e}"))?;
            // SAFETY: 源文件只读映射；Rocktier Table 从不写入源路径。
            let mmap = unsafe { memmap2::Mmap::map(&file) }
                .map_err(|e| format!("MMAP_ERROR: {e}"))?;
            let skip = match encoding_rs::Encoding::for_bom(&mmap) {
                Some((bom_enc, n)) if bom_enc == encoding_rs::UTF_8 => n,
                _ => 0,
            };
            let delimiter = match forced_delimiter {
                Some(d) => d,
                None => sniff_delimiter(&mmap[skip..], delimiter_hint(path)),
            };
            // 强制 UTF-8 不再整文件校验：首屏只读前缀，坏字节在解析时按 lossy 处理。
            return Ok(Source {
                backing: Backing::Mmap(mmap),
                skip,
                encoding: "UTF-8".to_string(),
                delimiter,
                size: file_size,
                temp_path: None,
                scan_path: Some(path.to_path_buf()),
            });
        }
        return transcode_source(path, enc, forced_delimiter, cache_dir, job);
    }

    let file = File::open(path).map_err(|e| format!("IO_ERROR: {e}"))?;
    // SAFETY: 同上，源文件只读映射。
    let mmap = unsafe { memmap2::Mmap::map(&file) }
        .map_err(|e| format!("MMAP_ERROR: {e}"))?;
    let raw: &[u8] = &mmap;
    let sample_len = raw.len().min(256 * 1024);
    let sample = &raw[..sample_len];
    let whole = sample_len == raw.len();

    if let Some((bom_enc, bom_len)) = encoding_rs::Encoding::for_bom(raw) {
        if bom_enc == encoding_rs::UTF_8 && looks_like_utf8(sample, whole) {
            let delimiter = match forced_delimiter {
                Some(d) => d,
                None => sniff_delimiter(&raw[bom_len..], delimiter_hint(path)),
            };
            return Ok(Source {
                backing: Backing::Mmap(mmap),
                skip: bom_len,
                encoding: "UTF-8".to_string(),
                delimiter,
                size: file_size,
                temp_path: None,
                scan_path: Some(path.to_path_buf()),
            });
        }
        drop(mmap);
        return transcode_source(path, bom_enc, forced_delimiter, cache_dir, job);
    }

    if looks_like_utf8(sample, whole) {
        let delimiter = match forced_delimiter {
            Some(d) => d,
            None => sniff_delimiter(raw, delimiter_hint(path)),
        };
        return Ok(Source {
            backing: Backing::Mmap(mmap),
            skip: 0,
            encoding: "UTF-8".to_string(),
            delimiter,
            size: file_size,
            temp_path: None,
            scan_path: Some(path.to_path_buf()),
        });
    }

    let mut detector = chardetng::EncodingDetector::new();
    detector.feed(sample, whole);
    let enc = detector.guess(None, true);
    drop(mmap);
    transcode_source(path, enc, forced_delimiter, cache_dir, job)
}

/// 为磁盘上的 UTF-8 临时缓存文件建立 mmap 源；`Drop` 时先释放映射再删临时文件。
pub fn source_from_temp_file(path: &Path, delimiter: Option<u8>) -> Result<Source, String> {
    let file = File::open(path).map_err(|e| format!("IO_ERROR: {e}"))?;
    // SAFETY: 临时缓存文件写入已完成且句柄关闭后不再修改。
    let mmap = unsafe { memmap2::Mmap::map(&file) }.map_err(|e| format!("MMAP_ERROR: {e}"))?;
    if mmap.is_empty() {
        drop(mmap);
        let _ = fs::remove_file(path);
        return Err("EMPTY_FILE".to_string());
    }
    let size = fs::metadata(path).map(|m| m.len()).unwrap_or(mmap.len() as u64);
    let delimiter = delimiter.unwrap_or_else(|| sniff_delimiter(&mmap, None));
    Ok(Source {
        backing: Backing::Mmap(mmap),
        skip: 0,
        encoding: "UTF-8".to_string(),
        delimiter,
        size,
        temp_path: Some(path.to_path_buf()),
        scan_path: Some(path.to_path_buf()),
    })
}

fn transcode_source(
    path: &Path,
    enc: &'static encoding_rs::Encoding,
    forced_delimiter: Option<u8>,
    cache_dir: &Path,
    job: u64,
) -> Result<Source, String> {
    let size = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let file = File::open(path).map_err(|e| format!("IO_ERROR: {e}"))?;
    // SAFETY: 源文件只读映射。
    let mmap = unsafe { memmap2::Mmap::map(&file) }
        .map_err(|e| format!("MMAP_ERROR: {e}"))?;
    let temp_path = transcode_to_cache(&mmap, enc, cache_dir, job)?;
    drop(mmap);

    let tfile = File::open(&temp_path).map_err(|e| {
        let _ = fs::remove_file(&temp_path);
        format!("IO_ERROR: {e}")
    })?;
    // SAFETY: 临时文件只读映射，写入已完成且句柄关闭后不再修改。
    let tmap = unsafe { memmap2::Mmap::map(&tfile) }.map_err(|e| {
        let _ = fs::remove_file(&temp_path);
        format!("MMAP_ERROR: {e}")
    })?;
    if tmap.is_empty() {
        drop(tmap);
        let _ = fs::remove_file(&temp_path);
        return Err("EMPTY_FILE".to_string());
    }
    let delimiter = match forced_delimiter {
        Some(d) => d,
        None => sniff_delimiter(&tmap, delimiter_hint(path)),
    };
    Ok(Source {
        backing: Backing::Mmap(tmap),
        skip: 0,
        encoding: enc.name().to_string(),
        delimiter,
        size,
        temp_path: Some(temp_path.clone()),
        scan_path: Some(temp_path),
    })
}

fn transcode_to_cache(
    raw: &[u8],
    enc: &'static encoding_rs::Encoding,
    cache_dir: &Path,
    job: u64,
) -> Result<PathBuf, String> {
    fs::create_dir_all(cache_dir).map_err(|e| format!("IO_ERROR: {e}"))?;
    let temp_path = cache_dir.join(format!("job-{job}.utf8"));
    let write_result = (|| -> Result<(), String> {
        let file = File::create(&temp_path).map_err(|e| format!("IO_ERROR: {e}"))?;
        let mut writer = BufWriter::new(file);
        let mut decoder = enc.new_decoder_with_bom_removal();
        let mut out_buf = vec![0u8; 128 * 1024];
        let mut input_offset = 0usize;
        loop {
            let last = input_offset >= raw.len();
            let (result, read, written, _had_errors) =
                decoder.decode_to_utf8(&raw[input_offset..], &mut out_buf, last);
            input_offset += read;
            if written > 0 {
                writer
                    .write_all(&out_buf[..written])
                    .map_err(|e| format!("IO_ERROR: {e}"))?;
            }
            if result == encoding_rs::CoderResult::InputEmpty {
                if last {
                    break;
                }
            } else if read == 0 && written == 0 {
                return Err("DECODE_ERROR".to_string());
            }
        }
        writer.flush().map_err(|e| format!("IO_ERROR: {e}"))?;
        Ok(())
    })();
    match write_result {
        Ok(()) => Ok(temp_path),
        Err(e) => {
            let _ = fs::remove_file(&temp_path);
            Err(e)
        }
    }
}

// ── 分隔符嗅探 ──────────────────────────────────────────────────────

/// 在前 30 条非空记录上比较 `, \t ; |`：字段数一致率为主、平均字段数为辅，
/// 扩展名提示只作为轻微加权。
pub fn sniff_delimiter(data: &[u8], hint: Option<u8>) -> u8 {
    let candidates = *b",\t;|";
    let mut best = hint.unwrap_or(b',');
    let mut best_score = -1.0f64;
    for &delim in &candidates {
        let mut counts: Vec<usize> = Vec::new();
        let mut offset = 0usize;
        while offset < data.len() && counts.len() < 30 {
            let Some((field_count, next, blank)) = scan_record(data, offset, delim) else {
                break;
            };
            if next <= offset {
                break;
            }
            offset = next;
            if blank {
                continue;
            }
            counts.push(field_count);
        }
        if counts.is_empty() {
            continue;
        }
        let first = counts[0];
        if first < 2 {
            continue;
        }
        let consistent = counts.iter().filter(|&&c| c == first).count() as f64 / counts.len() as f64;
        let avg = counts.iter().sum::<usize>() as f64 / counts.len() as f64;
        let mut score = consistent * 10.0 + avg * 0.5 + counts.len().min(10) as f64 * 0.01;
        if hint == Some(delim) {
            score += 0.5;
        }
        if score > best_score {
            best_score = score;
            best = delim;
        }
    }
    best
}

// ── RFC 4180 记录解析 ───────────────────────────────────────────────

/// 从 `start` 解析一条记录，返回 (字段, 下一条记录起始偏移)。`start >= bytes.len()` 返回 None。
///
/// 宽容处理：闭引号后到分隔符之间的杂字符原样并入字段；CRLF / LF / CR 都算行结束；
/// 最后一条记录不要求结尾换行；字段按 UTF-8 lossy 转换（源已统一为 UTF-8）。
pub fn parse_record(bytes: &[u8], start: usize, delim: u8) -> Option<(Vec<String>, usize)> {
    if start >= bytes.len() {
        return None;
    }
    let mut fields: Vec<String> = Vec::new();
    let mut field: Vec<u8> = Vec::new();
    let mut i = start;
    let mut in_quotes = false;
    let mut at_field_start = true;
    loop {
        if i >= bytes.len() {
            fields.push(String::from_utf8_lossy(&field).into_owned());
            return Some((fields, i));
        }
        let b = bytes[i];
        if in_quotes {
            if b == b'"' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                    field.push(b'"');
                    i += 2;
                } else {
                    in_quotes = false;
                    i += 1;
                }
            } else {
                field.push(b);
                i += 1;
            }
            continue;
        }
        if at_field_start && b == b'"' {
            in_quotes = true;
            at_field_start = false;
            i += 1;
            continue;
        }
        if b == delim {
            fields.push(String::from_utf8_lossy(&field).into_owned());
            field.clear();
            at_field_start = true;
            i += 1;
            continue;
        }
        if b == b'\r' {
            fields.push(String::from_utf8_lossy(&field).into_owned());
            i += 1;
            if i < bytes.len() && bytes[i] == b'\n' {
                i += 1;
            }
            return Some((fields, i));
        }
        if b == b'\n' {
            fields.push(String::from_utf8_lossy(&field).into_owned());
            return Some((fields, i + 1));
        }
        field.push(b);
        at_field_start = false;
        i += 1;
    }
}

pub fn pad_row(mut row: Vec<String>, columns: usize) -> Vec<String> {
    if row.len() < columns {
        row.resize(columns, String::new());
    }
    row
}

/// 与 `parse_record` 相同的状态机，但只返回 (字段数, 下一记录偏移, 是否空记录)，
/// 后台扫描不再为每行/每字段分配 `String`。
fn scan_record(bytes: &[u8], start: usize, delim: u8) -> Option<(usize, usize, bool)> {
    if start >= bytes.len() {
        return None;
    }
    let mut fields = 1usize;
    let mut field_len = 0usize;
    let mut i = start;
    let mut in_quotes = false;
    let mut at_field_start = true;
    loop {
        if i >= bytes.len() {
            return Some((fields, i, fields == 1 && field_len == 0));
        }
        let b = bytes[i];
        if in_quotes {
            if b == b'"' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                    field_len += 1;
                    i += 2;
                } else {
                    in_quotes = false;
                    i += 1;
                }
            } else {
                field_len += 1;
                i += 1;
            }
            continue;
        }
        if at_field_start && b == b'"' {
            in_quotes = true;
            at_field_start = false;
            i += 1;
            continue;
        }
        if b == delim {
            fields += 1;
            field_len = 0;
            at_field_start = true;
            i += 1;
            continue;
        }
        if b == b'\r' {
            i += 1;
            if i < bytes.len() && bytes[i] == b'\n' {
                i += 1;
            }
            return Some((fields, i, fields == 1 && field_len == 0));
        }
        if b == b'\n' {
            return Some((fields, i + 1, fields == 1 && field_len == 0));
        }
        field_len += 1;
        at_field_start = false;
        i += 1;
    }
}

fn is_blank_record(fields: &[String]) -> bool {
    fields.len() == 1 && fields[0].is_empty()
}

// ── 稀疏锚点索引 ────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Anchor {
    pub row: u64,
    pub offset: u64,
}

/// 同步首屏种子：表头、前 200 行、已发现的锚点与是否已完成/被免费墙截断。
#[derive(Clone, Debug)]
pub struct Seed {
    pub header: Vec<String>,
    pub head_rows: Vec<Vec<String>>,
    pub anchors: Vec<Anchor>,
    pub total_rows: u64,
    pub columns: usize,
    pub warnings: u64,
    pub complete: bool,
    pub capped: bool,
    pub resume_offset: usize,
    pub resume_row: u64,
    pub data_offset: usize,
}

/// 索引状态（会话共享，后台线程增量填充）。
#[derive(Clone, Debug, Default)]
pub struct IndexState {
    pub header: Vec<String>,
    pub anchors: Vec<Anchor>,
    pub total_rows: u64,
    pub columns: usize,
    pub warnings: u64,
    pub complete: bool,
    pub capped: bool,
    pub data_offset: usize,
}

pub fn build_seed(data: &[u8], delimiter: u8, limit: Option<u64>) -> Result<Seed, String> {
    if data.is_empty() {
        return Err("EMPTY_FILE".to_string());
    }
    let (header, data_offset) = parse_record(data, 0, delimiter).ok_or_else(|| "EMPTY_FILE".to_string())?;

    let mut head_rows: Vec<Vec<String>> = Vec::new();
    let mut anchors: Vec<Anchor> = Vec::new();
    let mut total_rows = 0u64;
    let mut warnings = 0u64;
    let mut columns = header.len().max(1);
    let mut offset = data_offset;
    let mut complete = false;
    let mut capped = false;

    loop {
        if offset >= data.len() {
            complete = true;
            break;
        }
        if let Some(cap) = limit {
            if total_rows >= cap {
                if has_more_records(data, offset, delimiter) {
                    capped = true;
                } else {
                    complete = true;
                }
                break;
            }
        }
        if head_rows.len() >= HEAD_ROWS {
            break;
        }
        let record_start = offset;
        let Some((row, next)) = parse_record(data, offset, delimiter) else {
            complete = true;
            break;
        };
        if next <= offset {
            complete = true;
            break;
        }
        offset = next;
        if is_blank_record(&row) {
            continue;
        }
        if total_rows.is_multiple_of(ANCHOR_STRIDE) {
            anchors.push(Anchor {
                row: total_rows,
                offset: record_start as u64,
            });
        }
        if row.len() != header.len() {
            warnings += 1;
        }
        if row.len() > columns {
            columns = row.len();
        }
        total_rows += 1;
        if head_rows.len() < HEAD_ROWS {
            head_rows.push(row);
        }
    }

    Ok(Seed {
        header,
        head_rows,
        anchors,
        total_rows,
        columns,
        warnings,
        complete,
        capped,
        resume_offset: offset,
        resume_row: total_rows,
        data_offset,
    })
}

fn has_more_records(data: &[u8], mut offset: usize, delimiter: u8) -> bool {
    while offset < data.len() {
        match scan_record(data, offset, delimiter) {
            Some((_, next, blank)) => {
                if !blank {
                    return true;
                }
                if next <= offset {
                    return false;
                }
                offset = next;
            }
            None => return false,
        }
    }
    false
}

/// 后台续扫产物：扫描到 `end_offset` 之前的记录并更新索引快照。
pub struct ScanChunk {
    pub total_rows: u64,
    pub columns: usize,
    pub warnings: u64,
    pub complete: bool,
    pub capped: bool,
    pub next_offset: usize,
    pub next_row: u64,
}

/// 从 `start_offset` / `start_row` 续扫，直到 EOF、达到免费上限或超过 `max_bytes`。
#[allow(clippy::too_many_arguments)]
pub fn scan_chunk(
    data: &[u8],
    delimiter: u8,
    header_len: usize,
    limit: Option<u64>,
    start_offset: usize,
    start_row: u64,
    start_columns: usize,
    start_warnings: u64,
    max_bytes: usize,
) -> (ScanChunk, Vec<Anchor>) {
    let mut anchors: Vec<Anchor> = Vec::new();
    let mut offset = start_offset;
    let mut total_rows = start_row;
    let mut columns = start_columns;
    let mut warnings = start_warnings;
    let mut complete = false;
    let mut capped = false;
    let scan_start = offset;

    loop {
        if offset >= data.len() {
            complete = true;
            break;
        }
        if let Some(cap) = limit {
            if total_rows >= cap {
                if has_more_records(data, offset, delimiter) {
                    capped = true;
                } else {
                    complete = true;
                }
                break;
            }
        }
        if offset.saturating_sub(scan_start) >= max_bytes {
            break;
        }
        let record_start = offset;
        let Some((row_len, next, blank)) = scan_record(data, offset, delimiter) else {
            complete = true;
            break;
        };
        if next <= offset {
            complete = true;
            break;
        }
        offset = next;
        if blank {
            continue;
        }
        if total_rows.is_multiple_of(ANCHOR_STRIDE) {
            anchors.push(Anchor {
                row: total_rows,
                offset: record_start as u64,
            });
        }
        if row_len != header_len {
            warnings += 1;
        }
        if row_len > columns {
            columns = row_len;
        }
        total_rows += 1;
    }

    let chunk = ScanChunk {
        total_rows,
        columns,
        warnings,
        complete,
        capped,
        next_offset: offset,
        next_row: total_rows,
    };
    (chunk, anchors)
}

/// macOS 后台扫描：按固定大小的 `File::read` 读取已准备好 UTF-8 文件，复用 4MB 缓冲区，
/// 逐字节推进与 `scan_chunk` 相同的 RFC 4180 状态机（含跨块引号/CRLF/记录边界搬运）。
#[cfg(target_os = "macos")]
#[allow(clippy::too_many_arguments)]
fn scan_chunk_streaming(
    path: &Path,
    base_skip: usize,
    delimiter: u8,
    header_len: usize,
    limit: Option<u64>,
    start_offset: usize,
    start_row: u64,
    start_columns: usize,
    start_warnings: u64,
    max_bytes: usize,
) -> Result<(ScanChunk, Vec<Anchor>), String> {
    use std::io::{Read, Seek, SeekFrom};

    let raw_len = fs::metadata(path)
        .map_err(|e| format!("IO_ERROR: {e}"))?
        .len() as usize;
    let file_len = raw_len.saturating_sub(base_skip);
    let mut file = File::open(path).map_err(|e| format!("IO_ERROR: {e}"))?;
    file.seek(SeekFrom::Start((base_skip + start_offset) as u64))
        .map_err(|e| format!("IO_ERROR: {e}"))?;

    let read_size = max_bytes.clamp(64 * 1024, SCAN_CHUNK_BYTES);
    let mut buf = vec![0u8; read_size];
    let mut abs_base = start_offset;
    let mut record_start = start_offset;
    let mut fields = 1usize;
    let mut field_len = 0usize;
    let mut in_quotes = false;
    let mut at_field_start = true;
    let mut pending_quote = false;
    let mut skip_lf = false;

    let mut total_rows = start_row;
    let mut columns = start_columns;
    let mut warnings = start_warnings;
    let mut anchors: Vec<Anchor> = Vec::new();
    let mut limit_reached = limit.is_some_and(|cap| start_row >= cap);
    let mut capped = false;
    let mut complete = false;
    let mut stopped = false;
    let mut capped_offset = start_offset;
    let final_offset: usize;

    macro_rules! finish_record {
        ($fields:expr, $field_len:expr, $rec_start:expr) => {{
            let blank = $fields == 1 && $field_len == 0;
            if !blank {
                if limit_reached {
                    capped = true;
                    stopped = true;
                    capped_offset = $rec_start;
                } else {
                    if total_rows.is_multiple_of(ANCHOR_STRIDE) {
                        anchors.push(Anchor {
                            row: total_rows,
                            offset: $rec_start as u64,
                        });
                    }
                    if $fields != header_len {
                        warnings += 1;
                    }
                    if $fields > columns {
                        columns = $fields;
                    }
                    total_rows += 1;
                    if let Some(cap) = limit {
                        if total_rows >= cap {
                            limit_reached = true;
                        }
                    }
                }
            }
        }};
    }

    'outer: loop {
        let n = file.read(&mut buf).map_err(|e| format!("IO_ERROR: {e}"))?;
        if n == 0 {
            if record_start < file_len {
                let blank = fields == 1 && field_len == 0;
                if !blank {
                    if limit_reached {
                        capped = true;
                        stopped = true;
                        capped_offset = record_start;
                    } else {
                        if total_rows.is_multiple_of(ANCHOR_STRIDE) {
                            anchors.push(Anchor {
                                row: total_rows,
                                offset: record_start as u64,
                            });
                        }
                        if fields != header_len {
                            warnings += 1;
                        }
                        if fields > columns {
                            columns = fields;
                        }
                        total_rows += 1;
                    }
                }
            }
            if stopped {
                final_offset = capped_offset;
            } else {
                final_offset = file_len;
                complete = !capped;
            }
            break 'outer;
        }
        let base = abs_base;
        let mut i = 0usize;
        while i < n {
            if skip_lf {
                skip_lf = false;
                if buf[i] == b'\n' {
                    i += 1;
                    record_start = base + i;
                    continue;
                }
                record_start = base + i;
            }
            if pending_quote {
                pending_quote = false;
                if buf[i] == b'"' {
                    field_len += 1;
                    i += 1;
                    continue;
                }
                in_quotes = false;
            }
            let b = buf[i];
            if in_quotes {
                if b == b'"' {
                    if i + 1 < n {
                        if buf[i + 1] == b'"' {
                            field_len += 1;
                            i += 2;
                            continue;
                        }
                        in_quotes = false;
                        i += 1;
                        continue;
                    }
                    pending_quote = true;
                    i += 1;
                    continue;
                }
                field_len += 1;
                i += 1;
                continue;
            }
            if at_field_start && b == b'"' {
                in_quotes = true;
                at_field_start = false;
                i += 1;
                continue;
            }
            if b == delimiter {
                fields += 1;
                field_len = 0;
                at_field_start = true;
                i += 1;
                continue;
            }
            if b == b'\r' {
                let rec_start = record_start;
                if i + 1 < n && buf[i + 1] == b'\n' {
                    i += 2;
                } else {
                    i += 1;
                    skip_lf = true;
                }
                let next_abs = base + i;
                finish_record!(fields, field_len, rec_start);
                fields = 1;
                field_len = 0;
                in_quotes = false;
                at_field_start = true;
                record_start = next_abs;
                if stopped {
                    final_offset = capped_offset;
                    break 'outer;
                }
                if !limit_reached && next_abs.saturating_sub(start_offset) >= max_bytes {
                    complete = next_abs >= file_len;
                    final_offset = next_abs;
                    break 'outer;
                }
                continue;
            }
            if b == b'\n' {
                let rec_start = record_start;
                let next_abs = base + i + 1;
                finish_record!(fields, field_len, rec_start);
                fields = 1;
                field_len = 0;
                in_quotes = false;
                at_field_start = true;
                record_start = next_abs;
                i += 1;
                if stopped {
                    final_offset = capped_offset;
                    break 'outer;
                }
                if !limit_reached && next_abs.saturating_sub(start_offset) >= max_bytes {
                    complete = next_abs >= file_len;
                    final_offset = next_abs;
                    break 'outer;
                }
                continue;
            }
            field_len += 1;
            at_field_start = false;
            i += 1;
        }
        abs_base = base + n;
    }

    Ok((
        ScanChunk {
            total_rows,
            columns,
            warnings,
            complete,
            capped,
            next_offset: final_offset,
            next_row: total_rows,
        },
        anchors,
    ))
}

fn locate(index: &IndexState, data_len: usize, start: u64) -> (usize, u64) {
    if !index.anchors.is_empty() {
        let pos = index.anchors.partition_point(|a| a.row <= start);
        if pos > 0 {
            let anchor = &index.anchors[pos - 1];
            let offset = anchor.offset as usize;
            if offset <= data_len {
                return (offset, anchor.row);
            }
        }
    }
    (index.data_offset.min(data_len), 0)
}

/// 读取 `[start, start + count)` 数据行，按列数补空字段（不截断多出的字段）。
pub fn get_rows(
    data: &[u8],
    index: &IndexState,
    delimiter: u8,
    start: u64,
    count: usize,
) -> Vec<Vec<String>> {
    if count == 0 || start >= index.total_rows {
        return Vec::new();
    }
    let end = start.saturating_add(count as u64).min(index.total_rows);
    let (mut offset, mut row) = locate(index, data.len(), start);
    let mut rows: Vec<Vec<String>> = Vec::new();
    while row < end && offset < data.len() {
        let Some((record, next)) = parse_record(data, offset, delimiter) else {
            break;
        };
        if next <= offset {
            break;
        }
        offset = next;
        if is_blank_record(&record) {
            continue;
        }
        if row >= start {
            rows.push(pad_row(record, index.columns));
        }
        row += 1;
    }
    rows
}

// ── 查找 ────────────────────────────────────────────────────────────

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub row: u64,
    pub col: usize,
    pub value: String,
}

#[derive(Clone, Debug)]
pub struct SearchOutcome {
    pub hits: Vec<SearchHit>,
    pub cancelled: bool,
    pub scanned_rows: u64,
    pub complete: bool,
}

fn field_matches(field: &str, query: &str, needle_lower: &str, ascii_only: bool, case_sensitive: bool) -> bool {
    if case_sensitive {
        return field.contains(query);
    }
    if ascii_only && field.is_ascii() {
        return field.to_ascii_lowercase().contains(needle_lower);
    }
    field.to_lowercase().contains(needle_lower)
}

fn truncate_value(value: &str, max_chars: usize) -> String {
    let mut out: String = value.chars().take(max_chars).collect();
    if value.chars().count() > max_chars {
        out.push('…');
    }
    out
}

#[allow(clippy::too_many_arguments)]
pub fn find_cells(
    data: &[u8],
    index: &IndexState,
    delimiter: u8,
    query: &str,
    from_row: u64,
    case_sensitive: bool,
    limit: usize,
    is_cancelled: &dyn Fn() -> bool,
) -> SearchOutcome {
    let mut outcome = SearchOutcome {
        hits: Vec::new(),
        cancelled: false,
        scanned_rows: 0,
        complete: true,
    };
    if query.is_empty() || from_row >= index.total_rows || index.total_rows == 0 || limit == 0 {
        return outcome;
    }
    let needle_lower = query.to_lowercase();
    let ascii_only = query.is_ascii();
    let (mut offset, mut row) = locate(index, data.len(), from_row);
    while row < index.total_rows && offset < data.len() {
        if (row & 0x3FF) == 0 && is_cancelled() {
            outcome.cancelled = true;
            outcome.complete = false;
            return outcome;
        }
        let Some((record, next)) = parse_record(data, offset, delimiter) else {
            break;
        };
        if next <= offset {
            break;
        }
        offset = next;
        if is_blank_record(&record) {
            continue;
        }
        outcome.scanned_rows += 1;
        if row >= from_row {
            for (col, field) in record.iter().enumerate() {
                if field_matches(field, query, &needle_lower, ascii_only, case_sensitive) {
                    outcome.hits.push(SearchHit {
                        row,
                        col,
                        value: truncate_value(field, 200),
                    });
                    if outcome.hits.len() >= limit {
                        outcome.complete = row + 1 >= index.total_rows;
                        return outcome;
                    }
                }
            }
        }
        row += 1;
    }
    outcome
}

// ── 列统计（Column Profiler） ───────────────────────────────────────

/// 唯一值精确统计上限：超过后停止把新值塞进哈希集合并标记 `uniqueCapped`，
/// 避免百万行大表把每个单元格都搬进内存推高 RSS。
pub const PROFILE_UNIQUE_CAP: usize = 200_000;

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnProfile {
    pub column: usize,
    pub total_rows: u64,
    pub non_empty: u64,
    pub empty: u64,
    pub unique: u64,
    pub unique_capped: bool,
    pub numeric: bool,
    pub numeric_count: u64,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub sum: f64,
    pub avg: f64,
    pub cancelled: bool,
    pub complete: bool,
}

struct ProfileAccumulator {
    column: usize,
    total_rows: u64,
    non_empty: u64,
    empty: u64,
    unique: u64,
    unique_capped: bool,
    seen: HashSet<String>,
    all_numeric: bool,
    numeric_count: u64,
    min: Option<f64>,
    max: Option<f64>,
    sum: f64,
}

impl ProfileAccumulator {
    fn new(column: usize) -> Self {
        ProfileAccumulator {
            column,
            total_rows: 0,
            non_empty: 0,
            empty: 0,
            unique: 0,
            unique_capped: false,
            seen: HashSet::new(),
            all_numeric: true,
            numeric_count: 0,
            min: None,
            max: None,
            sum: 0.0,
        }
    }

    fn add_value(&mut self, value: &str) {
        self.total_rows += 1;
        if value.is_empty() {
            self.empty += 1;
            return;
        }
        self.non_empty += 1;
        if !self.unique_capped && !self.seen.contains(value) {
            if self.seen.len() >= PROFILE_UNIQUE_CAP {
                self.unique_capped = true;
                self.seen.clear();
                self.seen.shrink_to_fit();
            } else {
                self.seen.insert(value.to_string());
                self.unique += 1;
            }
        }
        let trimmed = value.trim();
        if let Some(number) = parse_plain_number(trimmed) {
            self.numeric_count += 1;
            self.min = Some(match self.min {
                Some(current) => current.min(number),
                None => number,
            });
            self.max = Some(match self.max {
                Some(current) => current.max(number),
                None => number,
            });
            self.sum += number;
        } else {
            self.all_numeric = false;
        }
    }

    fn add_record(&mut self, record: &[String]) {
        match record.get(self.column) {
            Some(value) => self.add_value(value),
            None => self.add_value(""),
        }
    }

    fn finish(self, cancelled: bool, complete: bool) -> ColumnProfile {
        let numeric = self.numeric_count > 0 && self.all_numeric;
        let avg = if self.numeric_count > 0 {
            self.sum / self.numeric_count as f64
        } else {
            0.0
        };
        ColumnProfile {
            column: self.column,
            total_rows: self.total_rows,
            non_empty: self.non_empty,
            empty: self.empty,
            unique: self.unique,
            unique_capped: self.unique_capped,
            numeric,
            numeric_count: self.numeric_count,
            min: if numeric { self.min } else { None },
            max: if numeric { self.max } else { None },
            sum: if numeric { self.sum } else { 0.0 },
            avg: if numeric { avg } else { 0.0 },
            cancelled,
            complete,
        }
    }
}

/// 对内存切片做流式列统计：不把行收集到 Vec，只维护累计值与有上限的唯一值集合。
/// `is_cancelled` 每 1024 行检查一次；`on_progress` 每 65536 行回报已扫行数。
pub fn profile_column_bytes(
    data: &[u8],
    delimiter: u8,
    column: usize,
    row_limit: Option<u64>,
    is_cancelled: &dyn Fn() -> bool,
    on_progress: &dyn Fn(u64),
) -> ColumnProfile {
    let Some((_header, data_offset)) = parse_record(data, 0, delimiter) else {
        return ProfileAccumulator::new(column).finish(false, true);
    };
    let mut acc = ProfileAccumulator::new(column);
    let mut offset = data_offset;
    loop {
        if let Some(cap) = row_limit {
            if acc.total_rows >= cap {
                break;
            }
        }
        if offset >= data.len() {
            break;
        }
        if (acc.total_rows & 1023) == 0 && is_cancelled() {
            return acc.finish(true, false);
        }
        let Some((record, next)) = parse_record(data, offset, delimiter) else {
            break;
        };
        if next <= offset {
            break;
        }
        offset = next;
        if is_blank_record(&record) {
            continue;
        }
        acc.add_record(&record);
        if acc.total_rows % 65_536 == 0 {
            on_progress(acc.total_rows);
        }
    }
    let complete = offset >= data.len();
    acc.finish(false, complete)
}

#[cfg(target_os = "macos")]
struct StreamingProfile {
    column: usize,
    header_done: bool,
    fields: usize,
    field_len: usize,
    field: Vec<u8>,
    captured: Option<String>,
    in_quotes: bool,
    at_field_start: bool,
}

#[cfg(target_os = "macos")]
impl StreamingProfile {
    fn new(column: usize) -> Self {
        StreamingProfile {
            column,
            header_done: false,
            fields: 1,
            field_len: 0,
            field: Vec::new(),
            captured: None,
            in_quotes: false,
            at_field_start: true,
        }
    }

    fn collecting(&self) -> bool {
        self.fields - 1 == self.column
    }

    fn push_byte(&mut self, b: u8) {
        if self.collecting() {
            self.field.push(b);
        }
        self.field_len += 1;
    }

    fn end_field(&mut self) {
        if self.collecting() {
            self.captured = Some(String::from_utf8_lossy(&self.field).into_owned());
            self.field.clear();
        }
    }

    /// 结束一条记录；返回是否真的给统计器加了一行（非表头、非空行）。
    fn end_record(&mut self, acc: &mut ProfileAccumulator) -> bool {
        if self.collecting() && self.captured.is_none() {
            self.captured = Some(String::from_utf8_lossy(&self.field).into_owned());
        }
        let blank = self.fields == 1 && self.field_len == 0;
        let mut added = false;
        if !self.header_done {
            self.header_done = true;
        } else if !blank {
            let value = self.captured.take().unwrap_or_default();
            acc.add_value(&value);
            added = true;
        }
        self.fields = 1;
        self.field_len = 0;
        self.field.clear();
        self.captured = None;
        self.in_quotes = false;
        self.at_field_start = true;
        added
    }
}

/// macOS 流式列统计：4MB 分块 `File::read` + 增量 RFC 4180 字段状态机，
/// 与 `scan_chunk_streaming` 同为「大文件不驻留整片 mmap」的路径。
#[cfg(target_os = "macos")]
#[allow(clippy::too_many_arguments)]
fn profile_column_streaming(
    path: &Path,
    base_skip: usize,
    delimiter: u8,
    column: usize,
    row_limit: Option<u64>,
    is_cancelled: &dyn Fn() -> bool,
    on_progress: &dyn Fn(u64),
) -> Result<ColumnProfile, String> {
    use std::io::{Read, Seek, SeekFrom};

    let mut file = File::open(path).map_err(|e| format!("IO_ERROR: {e}"))?;
    file.seek(SeekFrom::Start(base_skip as u64))
        .map_err(|e| format!("IO_ERROR: {e}"))?;
    let mut buf = vec![0u8; SCAN_CHUNK_BYTES];
    let mut acc = ProfileAccumulator::new(column);
    let mut state = StreamingProfile::new(column);
    let mut pending_quote = false;
    let mut skip_lf = false;
    let mut stopped = false;
    let mut cancelled = false;
    let mut reached_eof = false;

    'outer: loop {
        let n = file.read(&mut buf).map_err(|e| format!("IO_ERROR: {e}"))?;
        if n == 0 {
            reached_eof = true;
            if state.field_len > 0
                || state.fields > 1
                || !state.field.is_empty()
                || state.captured.is_some()
            {
                let added = state.end_record(&mut acc);
                if added && acc.total_rows % 65_536 == 0 {
                    on_progress(acc.total_rows);
                }
            }
            break 'outer;
        }
        let mut i = 0usize;
        while i < n {
            if skip_lf {
                skip_lf = false;
                if buf[i] == b'\n' {
                    i += 1;
                    continue;
                }
            }
            if pending_quote {
                pending_quote = false;
                if buf[i] == b'"' {
                    state.push_byte(b'"');
                    i += 1;
                    continue;
                }
                state.in_quotes = false;
            }
            let b = buf[i];
            if state.in_quotes {
                if b == b'"' {
                    if i + 1 < n {
                        if buf[i + 1] == b'"' {
                            state.push_byte(b'"');
                            i += 2;
                            continue;
                        }
                        state.in_quotes = false;
                        i += 1;
                        continue;
                    }
                    pending_quote = true;
                    i += 1;
                    continue;
                }
                state.push_byte(b);
                i += 1;
                continue;
            }
            if state.at_field_start && b == b'"' {
                state.in_quotes = true;
                state.at_field_start = false;
                i += 1;
                continue;
            }
            if b == delimiter {
                state.end_field();
                state.fields += 1;
                state.field_len = 0;
                state.at_field_start = true;
                i += 1;
                continue;
            }
            if b == b'\r' || b == b'\n' {
                let added = state.end_record(&mut acc);
                if added {
                    if acc.total_rows % 65_536 == 0 {
                        on_progress(acc.total_rows);
                    }
                    if (acc.total_rows & 1023) == 0 && is_cancelled() {
                        cancelled = true;
                        stopped = true;
                    }
                    if let Some(cap) = row_limit {
                        if acc.total_rows >= cap {
                            stopped = true;
                        }
                    }
                }
                if b == b'\r' {
                    i += 1;
                    if i < n && buf[i] == b'\n' {
                        i += 1;
                    } else if i >= n {
                        skip_lf = true;
                    }
                } else {
                    i += 1;
                }
                if stopped {
                    break 'outer;
                }
                continue;
            }
            state.push_byte(b);
            state.at_field_start = false;
            i += 1;
        }
    }

    let complete = reached_eof && !stopped && !cancelled;
    Ok(acc.finish(cancelled, complete))
}

// ── 导出 ────────────────────────────────────────────────────────────

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub path: String,
    pub rows: u64,
    pub bytes: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FilterOp {
    Contains,
    Equals,
    NonEmpty,
    #[serde(rename = "not_contains")]
    NotContains,
    #[serde(rename = "not_equals")]
    NotEquals,
    #[serde(rename = "starts_with")]
    StartsWith,
    Empty,
    Gt,
    Gte,
    Lt,
    Lte,
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnFilter {
    pub column: usize,
    pub op: FilterOp,
    #[serde(default)]
    pub value: String,
}

fn contains_ci(value: &str, needle: &str, needle_lower: &str) -> bool {
    if needle.is_empty() {
        return true;
    }
    if value.is_ascii() && needle_lower.is_ascii() {
        value.to_ascii_lowercase().contains(needle_lower)
    } else {
        value.to_lowercase().contains(needle_lower)
    }
}

fn equals_ci(value: &str, needle: &str, needle_lower: &str) -> bool {
    if value.is_ascii() && needle.is_ascii() {
        value.eq_ignore_ascii_case(needle)
    } else {
        value.to_lowercase() == needle_lower
    }
}

fn compare_filter_values(value: &str, needle: &str, needle_lower: &str) -> std::cmp::Ordering {
    let left = value.trim();
    let right = needle.trim();
    if let (Some(a), Some(b)) = (parse_plain_number(left), parse_plain_number(right)) {
        return a.partial_cmp(&b).unwrap_or(std::cmp::Ordering::Equal);
    }
    if value.is_ascii() && needle.is_ascii() {
        value
            .to_ascii_lowercase()
            .cmp(&needle.to_ascii_lowercase())
    } else {
        value.to_lowercase().as_str().cmp(needle_lower)
    }
}

fn filter_matches_field(value: &str, filter: &ColumnFilter, needle_lower: &str) -> bool {
    match filter.op {
        FilterOp::NonEmpty => !value.is_empty(),
        FilterOp::Empty => value.is_empty(),
        FilterOp::Contains => contains_ci(value, &filter.value, needle_lower),
        FilterOp::NotContains => !contains_ci(value, &filter.value, needle_lower),
        FilterOp::Equals => equals_ci(value, &filter.value, needle_lower),
        FilterOp::NotEquals => !equals_ci(value, &filter.value, needle_lower),
        FilterOp::StartsWith => {
            if filter.value.is_empty() {
                true
            } else if value.is_ascii() && filter.value.is_ascii() {
                value.to_ascii_lowercase().starts_with(needle_lower)
            } else {
                value.to_lowercase().starts_with(needle_lower)
            }
        }
        FilterOp::Gt => compare_filter_values(value, &filter.value, needle_lower).is_gt(),
        FilterOp::Gte => compare_filter_values(value, &filter.value, needle_lower).is_ge(),
        FilterOp::Lt => compare_filter_values(value, &filter.value, needle_lower).is_lt(),
        FilterOp::Lte => compare_filter_values(value, &filter.value, needle_lower).is_le(),
    }
}

/// 单行是否命中列筛选条件（contains / equals 大小写不敏感，nonempty 判非空）。
pub fn row_matches_filter(record: &[String], filter: &ColumnFilter) -> bool {
    let needle_lower = filter.value.to_lowercase();
    let value = record.get(filter.column).map(String::as_str).unwrap_or("");
    filter_matches_field(value, filter, &needle_lower)
}

fn row_matches_filter_cached(record: &[String], filter: &ColumnFilter, needle_lower: &str) -> bool {
    let value = record.get(filter.column).map(String::as_str).unwrap_or("");
    filter_matches_field(value, filter, needle_lower)
}

/// 清洗导出的流式行迭代器：按筛选条件与去重列（保留首次出现）逐条产出，
/// 不把整张源表读进内存。
struct CleanRows<'a> {
    data: &'a [u8],
    delimiter: u8,
    offset: usize,
    filter: Option<&'a ColumnFilter>,
    needle_lower: String,
    dedupe_column: Option<usize>,
    seen: HashSet<String>,
    emitted: u64,
    row_limit: Option<u64>,
    done: bool,
}

impl<'a> CleanRows<'a> {
    fn new(
        data: &'a [u8],
        delimiter: u8,
        filter: Option<&'a ColumnFilter>,
        dedupe_column: Option<usize>,
        row_limit: Option<u64>,
    ) -> Result<Self, String> {
        if data.is_empty() {
            return Err("EMPTY_FILE".to_string());
        }
        let (_header, data_offset) =
            parse_record(data, 0, delimiter).ok_or_else(|| "EMPTY_FILE".to_string())?;
        Ok(CleanRows {
            data,
            delimiter,
            offset: data_offset,
            filter,
            needle_lower: filter.map(|f| f.value.to_lowercase()).unwrap_or_default(),
            dedupe_column,
            seen: HashSet::new(),
            emitted: 0,
            row_limit,
            done: false,
        })
    }
}

impl Iterator for CleanRows<'_> {
    type Item = Vec<String>;

    fn next(&mut self) -> Option<Vec<String>> {
        if self.done {
            return None;
        }
        loop {
            if let Some(limit) = self.row_limit {
                if self.emitted >= limit {
                    self.done = true;
                    return None;
                }
            }
            if self.offset >= self.data.len() {
                self.done = true;
                return None;
            }
            let Some((record, next)) = parse_record(self.data, self.offset, self.delimiter) else {
                self.done = true;
                return None;
            };
            if next <= self.offset {
                self.done = true;
                return None;
            }
            self.offset = next;
            if is_blank_record(&record) {
                continue;
            }
            if let Some(filter) = self.filter {
                if !row_matches_filter_cached(&record, filter, &self.needle_lower) {
                    continue;
                }
            }
            if let Some(column) = self.dedupe_column {
                let key = record.get(column).cloned().unwrap_or_default();
                if !self.seen.insert(key) {
                    continue;
                }
            }
            self.emitted += 1;
            return Some(record);
        }
    }
}

pub fn needs_formula_guard(value: &str) -> bool {
    matches!(value.as_bytes().first(), Some(b'=') | Some(b'+') | Some(b'-') | Some(b'@') | Some(b'\t') | Some(b'\r'))
}

fn write_csv_field<W: Write>(w: &mut W, raw: &str, delim: u8, formula_guard: bool) -> std::io::Result<()> {
    if formula_guard && needs_formula_guard(raw) {
        w.write_all(b"'")?;
    }
    let must_quote = raw.as_bytes().contains(&delim)
        || raw.contains('"')
        || raw.contains('\n')
        || raw.contains('\r');
    if !must_quote {
        return w.write_all(raw.as_bytes());
    }
    w.write_all(b"\"")?;
    let bytes = raw.as_bytes();
    for &b in bytes {
        if b == b'"' {
            w.write_all(b"\"\"")?;
        } else {
            w.write_all(&[b])?;
        }
    }
    w.write_all(b"\"")
}

pub(crate) fn write_csv_row<W: Write>(
    w: &mut W,
    fields: &[String],
    delim: u8,
    formula_guard: bool,
) -> std::io::Result<()> {
    for (i, field) in fields.iter().enumerate() {
        if i > 0 {
            w.write_all(&[delim])?;
        }
        write_csv_field(w, field, delim, formula_guard)?;
    }
    w.write_all(b"\n")
}

/// 将源表导出为 UTF-8 无 BOM 的 CSV/TSV：先写同目录临时文件，成功后 rename 原子替换。
/// `row_limit = Some(10_000)` 即免费预览导出；`None` 为全量导出（许可由调用方把关）。
pub fn export_csv(
    data: &[u8],
    in_delimiter: u8,
    dest: &Path,
    out_delimiter: u8,
    include_header: bool,
    row_limit: Option<u64>,
    formula_guard: bool,
) -> Result<ExportResult, String> {
    if data.is_empty() {
        return Err("EMPTY_FILE".to_string());
    }
    let (header, data_offset) = parse_record(data, 0, in_delimiter).ok_or_else(|| "EMPTY_FILE".to_string())?;
    let parent = dest
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let file_name = dest
        .file_name()
        .ok_or_else(|| "INVALID_DEST".to_string())?
        .to_string_lossy()
        .into_owned();
    let tmp_path = parent.join(format!(".{file_name}.rocktier-tmp-{}", std::process::id()));

    let write_result = (|| -> Result<u64, String> {
        let file = File::create(&tmp_path).map_err(|e| format!("IO_ERROR: {e}"))?;
        let mut writer = BufWriter::new(file);
        if include_header {
            write_csv_row(&mut writer, &header, out_delimiter, formula_guard)
                .map_err(|e| format!("IO_ERROR: {e}"))?;
        }
        let mut offset = data_offset;
        let mut rows = 0u64;
        while offset < data.len() {
            if let Some(limit) = row_limit {
                if rows >= limit {
                    break;
                }
            }
            let Some((record, next)) = parse_record(data, offset, in_delimiter) else {
                break;
            };
            if next <= offset {
                break;
            }
            offset = next;
            if is_blank_record(&record) {
                continue;
            }
            write_csv_row(&mut writer, &record, out_delimiter, formula_guard)
                .map_err(|e| format!("IO_ERROR: {e}"))?;
            rows += 1;
        }
        writer.flush().map_err(|e| format!("IO_ERROR: {e}"))?;
        Ok(rows)
    })();

    let rows = match write_result {
        Ok(rows) => rows,
        Err(e) => {
            let _ = fs::remove_file(&tmp_path);
            return Err(e);
        }
    };
    if let Err(e) = fs::rename(&tmp_path, dest) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("IO_ERROR: {e}"));
    }
    let bytes = fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
    Ok(ExportResult {
        path: dest.to_string_lossy().into_owned(),
        rows,
        bytes,
        files: Vec::new(),
    })
}

/// 按列条件筛选 + 按列去重后导出 CSV/TSV：沿用原子临时文件替换与公式加固；
/// `row_limit = Some(10_000)` 限制的是**清洗后产出**的前 10,000 行（免费预览）。
#[allow(clippy::too_many_arguments)]
pub fn export_clean_csv(
    data: &[u8],
    in_delimiter: u8,
    dest: &Path,
    out_delimiter: u8,
    include_header: bool,
    row_limit: Option<u64>,
    formula_guard: bool,
    filter: Option<&ColumnFilter>,
    dedupe_column: Option<usize>,
) -> Result<ExportResult, String> {
    if data.is_empty() {
        return Err("EMPTY_FILE".to_string());
    }
    let (header, _data_offset) =
        parse_record(data, 0, in_delimiter).ok_or_else(|| "EMPTY_FILE".to_string())?;
    let parent = dest
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let file_name = dest
        .file_name()
        .ok_or_else(|| "INVALID_DEST".to_string())?
        .to_string_lossy()
        .into_owned();
    let tmp_path = parent.join(format!(".{file_name}.rocktier-tmp-{}", std::process::id()));

    let write_result = (|| -> Result<u64, String> {
        let file = File::create(&tmp_path).map_err(|e| format!("IO_ERROR: {e}"))?;
        let mut writer = BufWriter::new(file);
        if include_header {
            write_csv_row(&mut writer, &header, out_delimiter, formula_guard)
                .map_err(|e| format!("IO_ERROR: {e}"))?;
        }
        let mut rows = 0u64;
        for record in CleanRows::new(data, in_delimiter, filter, dedupe_column, row_limit)? {
            write_csv_row(&mut writer, &record, out_delimiter, formula_guard)
                .map_err(|e| format!("IO_ERROR: {e}"))?;
            rows += 1;
        }
        writer.flush().map_err(|e| format!("IO_ERROR: {e}"))?;
        Ok(rows)
    })();

    let rows = match write_result {
        Ok(rows) => rows,
        Err(e) => {
            let _ = fs::remove_file(&tmp_path);
            return Err(e);
        }
    };
    if let Err(e) = fs::rename(&tmp_path, dest) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("IO_ERROR: {e}"));
    }
    let bytes = fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
    Ok(ExportResult {
        path: dest.to_string_lossy().into_owned(),
        rows,
        bytes,
        files: Vec::new(),
    })
}

// ── XLSX 导出（文本保护） ────────────────────────────────────────────

/// Excel 单表最大数据行数（不含表头）。
pub const XLSX_MAX_DATA_ROWS: u64 = 1_048_575;
/// Excel 单表最大列数。
const XLSX_MAX_COLUMNS: usize = 16_384;
/// 回读校验保留的前 N 行。
const XLSX_VERIFY_ROWS: usize = 200;
/// 超过该行数跳过 calamine 整表回读（避免把百万行读入内存），写盘失败仍会报错。
const XLSX_VERIFY_MAX_ROWS: u64 = 20_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ColumnType {
    Auto,
    Text,
    Number,
    Date,
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnOverride {
    pub column: usize,
    pub kind: ColumnType,
}

fn override_kind(overrides: &[ColumnOverride], column: usize) -> ColumnType {
    overrides
        .iter()
        .rev()
        .find(|item| item.column == column)
        .map(|item| item.kind)
        .unwrap_or(ColumnType::Auto)
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnPlan {
    pub index: usize,
    pub name: String,
    pub kind: String,
    pub protected: bool,
    pub reasons: Vec<String>,
    pub samples: Vec<String>,
    pub precision_risk: bool,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxPlan {
    pub columns: Vec<ColumnPlan>,
    pub protected_columns: Vec<usize>,
    pub max_data_rows: u64,
}

#[derive(Clone)]
struct ColumnStats {
    auto_locked: bool,
    reasons: Vec<&'static str>,
    samples: Vec<String>,
    numeric_cells: u64,
    text_cells: u64,
    precision_risk: bool,
}

impl ColumnStats {
    fn new() -> Self {
        ColumnStats {
            auto_locked: false,
            reasons: Vec::new(),
            samples: Vec::new(),
            numeric_cells: 0,
            text_cells: 0,
            precision_risk: false,
        }
    }

    fn add_reason(&mut self, reason: &'static str) {
        if !self.reasons.contains(&reason) {
            self.reasons.push(reason);
        }
    }
}

pub struct XlsxLayout {
    header: Vec<String>,
    columns: usize,
    pub modes: Vec<ColumnType>,
    stats: Vec<ColumnStats>,
    rows: u64,
    data_offset: usize,
}

fn parse_plain_number(value: &str) -> Option<f64> {
    if !is_plain_number(value) {
        return None;
    }
    let parsed: f64 = value.parse().ok()?;
    if parsed.is_finite() {
        Some(parsed)
    } else {
        None
    }
}

fn parse_override_number(value: &str) -> Option<f64> {
    let text = value.trim();
    if text.is_empty() {
        return None;
    }
    let parsed: f64 = text.parse().ok()?;
    if parsed.is_finite() {
        Some(parsed)
    } else {
        None
    }
}

fn parse_override_date(value: &str) -> Option<(ExcelDateTime, bool)> {
    let text = value.trim();
    if text.len() < 8 || !text.contains('-') {
        return None;
    }
    let date_part = text.split([' ', 'T']).next().unwrap_or("");
    let mut parts = date_part.split('-');
    let year = parts.next()?;
    let month = parts.next()?;
    let day = parts.next()?;
    if parts.next().is_some() || year.len() != 4 || month.is_empty() || day.is_empty() {
        return None;
    }
    let all_digits = |part: &str| part.bytes().all(|b| b.is_ascii_digit());
    if !all_digits(year) || !all_digits(month) || !all_digits(day) {
        return None;
    }
    let has_time = text.contains(':');
    ExcelDateTime::parse_from_str(text).ok().map(|dt| (dt, has_time))
}

fn accumulate_xlsx_stats(stats: &mut Vec<ColumnStats>, columns: &mut usize, record: &[String]) {
    if record.len() > *columns {
        *columns = record.len();
        stats.resize_with(*columns, ColumnStats::new);
    }
    for (col, value) in record.iter().enumerate() {
        let stat = &mut stats[col];
        if value.is_empty() {
            continue;
        }
        if stat.samples.len() < 3 {
            stat.samples.push(value.clone());
        }
        if has_precision_risk(value) {
            stat.precision_risk = true;
        }
        if let Some(reason) = protection_reason(value) {
            stat.auto_locked = true;
            stat.add_reason(reason);
        }
        if parse_plain_number(value).is_some() {
            stat.numeric_cells += 1;
        } else {
            stat.text_cells += 1;
        }
    }
}

fn build_xlsx_layout(
    raw_header: Vec<String>,
    columns: usize,
    stats: Vec<ColumnStats>,
    rows: u64,
    data_offset: usize,
    overrides: &[ColumnOverride],
) -> Result<XlsxLayout, String> {
    if columns > XLSX_MAX_COLUMNS {
        return Err("TOO_MANY_COLUMNS".to_string());
    }
    let mut header = raw_header;
    header.resize(columns, String::new());
    let modes: Vec<ColumnType> = stats
        .iter()
        .enumerate()
        .map(|(col, stat)| match override_kind(overrides, col) {
            ColumnType::Auto if stat.auto_locked => ColumnType::Text,
            other => other,
        })
        .collect();
    Ok(XlsxLayout {
        header,
        columns,
        modes,
        stats,
        rows,
        data_offset,
    })
}

pub fn scan_xlsx_layout(
    data: &[u8],
    in_delimiter: u8,
    row_limit: Option<u64>,
    scan_limit: Option<u64>,
    overrides: &[ColumnOverride],
) -> Result<XlsxLayout, String> {
    if data.is_empty() {
        return Err("EMPTY_FILE".to_string());
    }
    let (raw_header, data_offset) =
        parse_record(data, 0, in_delimiter).ok_or_else(|| "EMPTY_FILE".to_string())?;
    let mut columns = raw_header.len();
    let mut stats: Vec<ColumnStats> = (0..columns).map(|_| ColumnStats::new()).collect();
    let limit = match (row_limit, scan_limit) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };
    let mut offset = data_offset;
    let mut rows = 0u64;
    while offset < data.len() {
        if limit.is_some_and(|max_rows| rows >= max_rows) {
            break;
        }
        let Some((record, next)) = parse_record(data, offset, in_delimiter) else {
            break;
        };
        if next <= offset {
            break;
        }
        offset = next;
        if is_blank_record(&record) {
            continue;
        }
        accumulate_xlsx_stats(&mut stats, &mut columns, &record);
        rows += 1;
    }
    build_xlsx_layout(raw_header, columns, stats, rows, data_offset, overrides)
}

fn scan_xlsx_layout_clean(
    data: &[u8],
    in_delimiter: u8,
    row_limit: Option<u64>,
    overrides: &[ColumnOverride],
    filter: Option<&ColumnFilter>,
    dedupe_column: Option<usize>,
) -> Result<XlsxLayout, String> {
    if data.is_empty() {
        return Err("EMPTY_FILE".to_string());
    }
    let (raw_header, data_offset) =
        parse_record(data, 0, in_delimiter).ok_or_else(|| "EMPTY_FILE".to_string())?;
    let mut columns = raw_header.len();
    let mut stats: Vec<ColumnStats> = (0..columns).map(|_| ColumnStats::new()).collect();
    let mut rows = 0u64;
    for record in CleanRows::new(data, in_delimiter, filter, dedupe_column, row_limit)? {
        accumulate_xlsx_stats(&mut stats, &mut columns, &record);
        rows += 1;
    }
    build_xlsx_layout(raw_header, columns, stats, rows, data_offset, overrides)
}

/// 导出前预检：抽样 `scan_rows` 行，返回每列的受保护状态与样本，供对话框展示与覆盖。
pub fn plan_xlsx(
    data: &[u8],
    in_delimiter: u8,
    overrides: &[ColumnOverride],
    scan_rows: u64,
) -> Result<XlsxPlan, String> {
    let layout = scan_xlsx_layout(data, in_delimiter, None, Some(scan_rows), overrides)?;
    let mut columns = Vec::with_capacity(layout.columns);
    let mut protected_columns = Vec::new();
    for (col, stat) in layout.stats.iter().enumerate() {
        let mode = layout.modes[col];
        let protected = mode == ColumnType::Text;
        if protected {
            protected_columns.push(col);
        }
        let kind = match mode {
            ColumnType::Text => "text",
            ColumnType::Number => "number",
            ColumnType::Date => "date",
            ColumnType::Auto => {
                if stat.numeric_cells > 0 && stat.text_cells == 0 {
                    "number"
                } else if stat.numeric_cells > 0 {
                    "mixed"
                } else if stat.text_cells > 0 {
                    "text"
                } else {
                    "empty"
                }
            }
        };
        let mut reasons: Vec<String> = if protected {
            stat.reasons.iter().map(|r| r.to_string()).collect()
        } else {
            Vec::new()
        };
        if protected && reasons.is_empty() {
            reasons.push("USER_TEXT".to_string());
        }
        columns.push(ColumnPlan {
            index: col,
            name: layout.header[col].clone(),
            kind: kind.to_string(),
            protected,
            reasons,
            samples: stat.samples.clone(),
            precision_risk: stat.precision_risk,
        });
    }
    Ok(XlsxPlan {
        columns,
        protected_columns,
        max_data_rows: XLSX_MAX_DATA_ROWS,
    })
}

struct XlsxFormats {
    text: Format,
    date: Format,
    datetime: Format,
}

struct WrittenVolume {
    tmp_path: PathBuf,
    final_path: PathBuf,
    rows: u64,
    verify_rows: Vec<Vec<String>>,
}

struct VolumeExpectation<'a> {
    header: &'a [String],
    rows: &'a [Vec<String>],
    modes: &'a [ColumnType],
    include_header: bool,
}

fn volume_paths(dest: &Path, volumes: u64) -> Vec<PathBuf> {
    if volumes <= 1 {
        return vec![dest.to_path_buf()];
    }
    let parent = dest
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let stem = dest
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "export".to_string());
    let ext = dest.extension().and_then(|e| e.to_str()).unwrap_or("xlsx");
    (1..=volumes)
        .map(|part| parent.join(format!("{stem}-part{part}.{ext}")))
        .collect()
}

fn tmp_xlsx_path(target: &Path, volume: u64) -> PathBuf {
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let file_name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "export.xlsx".to_string());
    parent.join(format!(
        ".{file_name}.rocktier-tmp-{}-{volume}.xlsx",
        std::process::id()
    ))
}

fn write_xlsx_row(
    worksheet: &mut Worksheet,
    sheet_row: u32,
    values: &[String],
    modes: &[ColumnType],
    formats: &XlsxFormats,
) -> Result<(), String> {
    for (col, value) in values.iter().enumerate() {
        if value.is_empty() {
            continue;
        }
        let col_index = col as u16;
        let mode = modes.get(col).copied().unwrap_or(ColumnType::Auto);
        match mode {
            ColumnType::Text => {
                worksheet
                    .write_string_with_format(sheet_row, col_index, value.as_str(), &formats.text)
                    .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
            }
            ColumnType::Number => {
                if let Some(number) = parse_override_number(value) {
                    worksheet
                        .write_number(sheet_row, col_index, number)
                        .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                } else {
                    worksheet
                        .write_string(sheet_row, col_index, value.as_str())
                        .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                }
            }
            ColumnType::Date => {
                if let Some((datetime, has_time)) = parse_override_date(value) {
                    let format = if has_time {
                        &formats.datetime
                    } else {
                        &formats.date
                    };
                    worksheet
                        .write_datetime_with_format(sheet_row, col_index, datetime, format)
                        .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                } else {
                    worksheet
                        .write_string(sheet_row, col_index, value.as_str())
                        .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                }
            }
            ColumnType::Auto => {
                if let Some(number) = parse_plain_number(value) {
                    worksheet
                        .write_number(sheet_row, col_index, number)
                        .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                } else {
                    worksheet
                        .write_string(sheet_row, col_index, value.as_str())
                        .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                }
            }
        }
    }
    Ok(())
}

fn range_cell(range: &calamine::Range<Data>, row: usize, col: usize) -> Option<&Data> {
    let (start_row, start_col) = range.start()?;
    let start_row = start_row as usize;
    let start_col = start_col as usize;
    if row < start_row || col < start_col {
        return None;
    }
    let (height, width) = range.get_size();
    let rel_row = row - start_row;
    let rel_col = col - start_col;
    if rel_row >= height || rel_col >= width {
        return None;
    }
    range.get((rel_row, rel_col))
}

fn data_as_number(data: &Data) -> Option<f64> {
    match data {
        Data::Float(value) => Some(*value),
        Data::Int(value) => Some(*value as f64),
        _ => None,
    }
}

fn numbers_close(left: f64, right: f64) -> bool {
    (left - right).abs() <= 1e-9 * left.abs().max(right.abs()).max(1.0)
}

fn verify_cell(
    range: &calamine::Range<Data>,
    row: usize,
    col: usize,
    expected: &str,
    mode: ColumnType,
) -> Result<(), String> {
    let cell = range_cell(range, row, col);
    if expected.is_empty() {
        return match cell {
            None | Some(Data::Empty) => Ok(()),
            Some(Data::String(text)) if text.is_empty() => Ok(()),
            _ => Err(format!("XLSX_VERIFY_FAILED: cell ({row},{col}) expected empty")),
        };
    }
    let effective = match mode {
        ColumnType::Auto => {
            if parse_plain_number(expected).is_some() {
                ColumnType::Number
            } else {
                ColumnType::Text
            }
        }
        other => other,
    };
    match effective {
        ColumnType::Text => match cell {
            Some(Data::String(text)) if text.as_str() == expected => Ok(()),
            _ => Err(format!(
                "XLSX_VERIFY_FAILED: cell ({row},{col}) expected text {expected:?}"
            )),
        },
        ColumnType::Number => {
            let expected_number = if mode == ColumnType::Number {
                parse_override_number(expected)
            } else {
                parse_plain_number(expected)
            };
            match expected_number {
                Some(want) => match cell.and_then(data_as_number) {
                    Some(got) if numbers_close(got, want) => Ok(()),
                    _ => Err(format!(
                        "XLSX_VERIFY_FAILED: cell ({row},{col}) expected number {expected:?}"
                    )),
                },
                None => match cell {
                    Some(Data::String(text)) if text.as_str() == expected => Ok(()),
                    _ => Err(format!(
                        "XLSX_VERIFY_FAILED: cell ({row},{col}) expected text fallback {expected:?}"
                    )),
                },
            }
        }
        ColumnType::Date => {
            if parse_override_date(expected).is_some() {
                match cell {
                    Some(Data::DateTime(_))
                    | Some(Data::DateTimeIso(_))
                    | Some(Data::Float(_))
                    | Some(Data::Int(_)) => Ok(()),
                    _ => Err(format!(
                        "XLSX_VERIFY_FAILED: cell ({row},{col}) expected date {expected:?}"
                    )),
                }
            } else {
                match cell {
                    Some(Data::String(text)) if text.as_str() == expected => Ok(()),
                    _ => Err(format!(
                        "XLSX_VERIFY_FAILED: cell ({row},{col}) expected text fallback {expected:?}"
                    )),
                }
            }
        }
        ColumnType::Auto => Ok(()),
    }
}

fn verify_xlsx_volume(path: &Path, expect: &VolumeExpectation) -> Result<(), String> {
    let mut workbook = calamine::open_workbook_auto(path)
        .map_err(|e| format!("XLSX_VERIFY_FAILED: {e}"))?;
    let range = workbook
        .worksheet_range_at(0)
        .ok_or_else(|| "XLSX_VERIFY_FAILED: missing worksheet".to_string())?
        .map_err(|e| format!("XLSX_VERIFY_FAILED: {e}"))?;
    let mut sheet_row = 0usize;
    if expect.include_header {
        for (col, name) in expect.header.iter().enumerate() {
            verify_cell(&range, sheet_row, col, name, ColumnType::Text)?;
        }
        sheet_row += 1;
    }
    for row in expect.rows {
        for (col, value) in row.iter().enumerate() {
            let mode = expect.modes.get(col).copied().unwrap_or(ColumnType::Auto);
            verify_cell(&range, sheet_row, col, value, mode)?;
        }
        sheet_row += 1;
    }
    Ok(())
}

/// 将源表导出为 `.xlsx`：`constant_memory` 流式写出，受保护列写字符串 + `@` 文本格式，
/// 超 1,048,575 数据行按 `name-partN.xlsx` 分卷；每卷写临时文件并用 calamine 回读校验，
/// 全部通过后原子 rename，任一步失败清理临时/已落盘产物。
///
/// `modes`：调用方已算好的列模式（如父会话 `scan_xlsx_layout` 的 `XlsxLayout.modes`）。
/// 拆表/导出等按子集重新统计的场景必须传它——否则列模式退回"本文件自算"，
/// 原表整列锁文本的值会在单行分表里退回数值（`1234.50` 显示成 `1234.5`）。
pub fn export_xlsx(
    data: &[u8],
    in_delimiter: u8,
    dest: &Path,
    include_header: bool,
    row_limit: Option<u64>,
    overrides: &[ColumnOverride],
    modes: Option<&[ColumnType]>,
) -> Result<ExportResult, String> {
    let mut layout = scan_xlsx_layout(data, in_delimiter, row_limit, None, overrides)?;
    let inherited_modes: Option<Vec<ColumnType>> =
        modes.map(|parent| parent.iter().copied().take(layout.columns).collect());
    if let Some(inherited) = &inherited_modes {
        layout.modes = inherited
            .iter()
            .enumerate()
            .map(|(col, mode)| match override_kind(overrides, col) {
                ColumnType::Auto => *mode,
                other => other,
            })
            .collect();
    }
    let volumes = if layout.rows == 0 {
        1
    } else {
        layout.rows.div_ceil(XLSX_MAX_DATA_ROWS)
    };
    let final_paths = volume_paths(dest, volumes);
    let formats = XlsxFormats {
        text: Format::new().set_num_format("@"),
        date: Format::new().set_num_format("yyyy-mm-dd"),
        datetime: Format::new().set_num_format("yyyy-mm-dd hh:mm:ss"),
    };
    let mut tmp_paths: Vec<PathBuf> = Vec::new();
    let mut written: Vec<WrittenVolume> = Vec::new();
    let mut offset = layout.data_offset;
    let mut total_rows = 0u64;

    let write_result = (|| -> Result<(), String> {
        for (volume_index, final_path) in final_paths.iter().enumerate() {
            let tmp_path = tmp_xlsx_path(final_path, volume_index as u64 + 1);
            tmp_paths.push(tmp_path.clone());
            let mut workbook = Workbook::new();
            let mut verify_rows: Vec<Vec<String>> = Vec::new();
            let mut volume_rows = 0u64;
            {
                let worksheet = workbook
                    .add_worksheet_with_constant_memory()
                    .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                for (col, mode) in layout.modes.iter().enumerate() {
                    if *mode == ColumnType::Text {
                        worksheet
                            .set_column_format(col as u16, &formats.text)
                            .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                    }
                }
                if include_header {
                    for (col, name) in layout.header.iter().enumerate() {
                        if !name.is_empty() {
                            worksheet
                                .write_string(0, col as u16, name.as_str())
                                .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                        }
                    }
                }
                let sheet_row_offset = u32::from(include_header);
                while offset < data.len()
                    && volume_rows < XLSX_MAX_DATA_ROWS
                    && total_rows < layout.rows
                {
                    let Some((record, next)) = parse_record(data, offset, in_delimiter) else {
                        break;
                    };
                    if next <= offset {
                        break;
                    }
                    offset = next;
                    if is_blank_record(&record) {
                        continue;
                    }
                    let mut row = record;
                    row.resize(layout.columns, String::new());
                    let sheet_row = sheet_row_offset + volume_rows as u32;
                    write_xlsx_row(worksheet, sheet_row, &row, &layout.modes, &formats)?;
                    if verify_rows.len() < XLSX_VERIFY_ROWS {
                        verify_rows.push(row);
                    }
                    volume_rows += 1;
                    total_rows += 1;
                }
            }
            workbook
                .save(&tmp_path)
                .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
            written.push(WrittenVolume {
                tmp_path,
                final_path: final_path.clone(),
                rows: volume_rows,
                verify_rows,
            });
        }
        Ok(())
    })();

    if let Err(error) = write_result {
        for path in &tmp_paths {
            let _ = fs::remove_file(path);
        }
        return Err(error);
    }

    for volume in &written {
        if volume.rows > XLSX_VERIFY_MAX_ROWS {
            continue;
        }
        let expect = VolumeExpectation {
            header: &layout.header,
            rows: &volume.verify_rows,
            modes: &layout.modes,
            include_header,
        };
        if let Err(error) = verify_xlsx_volume(&volume.tmp_path, &expect) {
            for path in &tmp_paths {
                let _ = fs::remove_file(path);
            }
            return Err(error);
        }
    }

    let mut renamed: Vec<PathBuf> = Vec::new();
    for volume in &written {
        if let Err(error) = fs::rename(&volume.tmp_path, &volume.final_path) {
            for other in &written {
                let _ = fs::remove_file(&other.tmp_path);
            }
            for path in &renamed {
                let _ = fs::remove_file(path);
            }
            return Err(format!("IO_ERROR: {error}"));
        }
        renamed.push(volume.final_path.clone());
    }

    let rows: u64 = written.iter().map(|volume| volume.rows).sum();
    let bytes: u64 = written
        .iter()
        .map(|volume| {
            fs::metadata(&volume.final_path)
                .map(|meta| meta.len())
                .unwrap_or(0)
        })
        .sum();
    let files: Vec<String> = written
        .iter()
        .map(|volume| volume.final_path.to_string_lossy().into_owned())
        .collect();
    let path = files
        .first()
        .cloned()
        .unwrap_or_else(|| dest.to_string_lossy().into_owned());
    Ok(ExportResult {
        path,
        rows,
        bytes,
        files,
    })
}

/// 按列条件筛选 + 按列去重后导出 XLSX：文本保护预检与实际写出都基于清洗后的行，
/// 仍沿用分卷、回读校验与原子重命名。`row_limit` 约束清洗后产出行数。
#[allow(clippy::too_many_arguments)]
pub fn export_xlsx_clean(
    data: &[u8],
    in_delimiter: u8,
    dest: &Path,
    include_header: bool,
    row_limit: Option<u64>,
    overrides: &[ColumnOverride],
    filter: Option<&ColumnFilter>,
    dedupe_column: Option<usize>,
) -> Result<ExportResult, String> {
    let layout =
        scan_xlsx_layout_clean(data, in_delimiter, row_limit, overrides, filter, dedupe_column)?;
    let volumes = if layout.rows == 0 {
        1
    } else {
        layout.rows.div_ceil(XLSX_MAX_DATA_ROWS)
    };
    let final_paths = volume_paths(dest, volumes);
    let formats = XlsxFormats {
        text: Format::new().set_num_format("@"),
        date: Format::new().set_num_format("yyyy-mm-dd"),
        datetime: Format::new().set_num_format("yyyy-mm-dd hh:mm:ss"),
    };
    let mut tmp_paths: Vec<PathBuf> = Vec::new();
    let mut written: Vec<WrittenVolume> = Vec::new();

    let write_result = (|| -> Result<(), String> {
        let mut rows_iter =
            CleanRows::new(data, in_delimiter, filter, dedupe_column, row_limit)?;
        for (volume_index, final_path) in final_paths.iter().enumerate() {
            let tmp_path = tmp_xlsx_path(final_path, volume_index as u64 + 1);
            tmp_paths.push(tmp_path.clone());
            let mut workbook = Workbook::new();
            let mut verify_rows: Vec<Vec<String>> = Vec::new();
            let mut volume_rows = 0u64;
            {
                let worksheet = workbook
                    .add_worksheet_with_constant_memory()
                    .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                for (col, mode) in layout.modes.iter().enumerate() {
                    if *mode == ColumnType::Text {
                        worksheet
                            .set_column_format(col as u16, &formats.text)
                            .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                    }
                }
                if include_header {
                    for (col, name) in layout.header.iter().enumerate() {
                        if !name.is_empty() {
                            worksheet
                                .write_string(0, col as u16, name.as_str())
                                .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                        }
                    }
                }
                let sheet_row_offset = u32::from(include_header);
                while volume_rows < XLSX_MAX_DATA_ROWS {
                    let Some(record) = rows_iter.next() else {
                        break;
                    };
                    let mut row = record;
                    row.resize(layout.columns, String::new());
                    let sheet_row = sheet_row_offset + volume_rows as u32;
                    write_xlsx_row(worksheet, sheet_row, &row, &layout.modes, &formats)?;
                    if verify_rows.len() < XLSX_VERIFY_ROWS {
                        verify_rows.push(row);
                    }
                    volume_rows += 1;
                }
            }
            workbook
                .save(&tmp_path)
                .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
            written.push(WrittenVolume {
                tmp_path,
                final_path: final_path.clone(),
                rows: volume_rows,
                verify_rows,
            });
        }
        Ok(())
    })();

    if let Err(error) = write_result {
        for path in &tmp_paths {
            let _ = fs::remove_file(path);
        }
        return Err(error);
    }

    for volume in &written {
        if volume.rows > XLSX_VERIFY_MAX_ROWS {
            continue;
        }
        let expect = VolumeExpectation {
            header: &layout.header,
            rows: &volume.verify_rows,
            modes: &layout.modes,
            include_header,
        };
        if let Err(error) = verify_xlsx_volume(&volume.tmp_path, &expect) {
            for path in &tmp_paths {
                let _ = fs::remove_file(path);
            }
            return Err(error);
        }
    }

    let mut renamed: Vec<PathBuf> = Vec::new();
    for volume in &written {
        if let Err(error) = fs::rename(&volume.tmp_path, &volume.final_path) {
            for other in &written {
                let _ = fs::remove_file(&other.tmp_path);
            }
            for path in &renamed {
                let _ = fs::remove_file(path);
            }
            return Err(format!("IO_ERROR: {error}"));
        }
        renamed.push(volume.final_path.clone());
    }

    let rows: u64 = written.iter().map(|volume| volume.rows).sum();
    let bytes: u64 = written
        .iter()
        .map(|volume| {
            fs::metadata(&volume.final_path)
                .map(|meta| meta.len())
                .unwrap_or(0)
        })
        .sum();
    let files: Vec<String> = written
        .iter()
        .map(|volume| volume.final_path.to_string_lossy().into_owned())
        .collect();
    let path = files
        .first()
        .cloned()
        .unwrap_or_else(|| dest.to_string_lossy().into_owned());
    Ok(ExportResult {
        path,
        rows,
        bytes,
        files,
    })
}

// ── 桌面端 Sheet Rescue 直通 ─────────────────────────────────────────

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RescueReason {
    pub reason: String,
    pub count: usize,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RescueChange {
    pub sheet: String,
    pub cell: String,
    pub value: String,
    pub reason: String,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RescueResult {
    pub path: String,
    pub bytes: u64,
    pub sheets: usize,
    pub locked: u64,
    pub images: u64,
    pub converted: bool,
    pub truncated: bool,
    pub reasons: Vec<RescueReason>,
    pub changes: Vec<RescueChange>,
}

/// 读入 `.xlsx`/`.xls` 并通过 `crates/sheet-rescue` 内核无损修复后写出目标文件：
/// 先写同目录临时文件再原子重命名，失败清理临时产物。源文件只读不改写。
pub fn rescue_sheet(src: &Path, dest: &Path) -> Result<RescueResult, String> {
    let input = fs::read(src).map_err(|e| format!("IO_ERROR: {e}"))?;
    let output = sheet_rescue::rescue(&input).map_err(|e| e.to_string())?;
    let parent = dest
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let file_name = dest
        .file_name()
        .ok_or_else(|| "INVALID_DEST".to_string())?
        .to_string_lossy()
        .into_owned();
    let tmp_path = parent.join(format!(
        ".{file_name}.rocktier-tmp-{}-rescue.xlsx",
        std::process::id()
    ));
    let write_result = (|| -> Result<(), String> {
        fs::write(&tmp_path, &output.bytes).map_err(|e| format!("IO_ERROR: {e}"))?;
        fs::rename(&tmp_path, dest).map_err(|e| format!("IO_ERROR: {e}"))
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(error);
    }
    let bytes = fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
    let sheet_rescue::Report {
        sheets,
        locked,
        images,
        converted,
        reasons,
        changes,
        truncated,
    } = output.report;
    Ok(RescueResult {
        path: dest.to_string_lossy().into_owned(),
        bytes,
        sheets,
        locked: locked as u64,
        images: images as u64,
        converted,
        truncated,
        reasons: reasons
            .into_iter()
            .map(|(reason, count)| RescueReason {
                reason: reason.to_string(),
                count,
            })
            .collect(),
        changes: changes
            .into_iter()
            .map(|change| RescueChange {
                sheet: change.sheet,
                cell: change.cell,
                value: change.value,
                reason: change.reason.to_string(),
            })
            .collect(),
    })
}

// ── 离线样本 ────────────────────────────────────────────────────────

fn format_sample_date(day_offset: u32) -> String {
    let month_lengths = [31u32, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let mut year = 2025u32;
    let mut day = day_offset % 730;
    if day >= 365 {
        day -= 365;
        year += 1;
    }
    let mut month = 1u32;
    for len in month_lengths.iter() {
        if day < *len {
            break;
        }
        day -= *len;
        month += 1;
    }
    format!("{year:04}-{month:02}-{:02}", day + 1)
}

fn sample_field(raw: &str) -> String {
    if raw.contains(',') || raw.contains('"') || raw.contains('\n') || raw.contains('\r') {
        format!("\"{}\"", raw.replace('"', "\"\""))
    } else {
        raw.to_string()
    }
}

/// 确定性合成 `rows` 条订单样例（含带逗号的客户名，用于验证 CSV 引号路径）。
pub fn sample_csv(rows: u64) -> Vec<u8> {
    let regions = [
        ("North America", ["New York", "Toronto", "Chicago", "Austin"]),
        ("Europe", ["Berlin", "London", "Madrid", "Stockholm"]),
        ("Asia Pacific", ["Singapore", "Tokyo", "Sydney", "Seoul"]),
        ("Latin America", ["Sao Paulo", "Bogota", "Lima", "Santiago"]),
    ];
    let products = [
        ("Standing Desk", 42900u64),
        ("Ergonomic Chair", 38900),
        ("Monitor Arm", 8900),
        ("Desk Lamp", 5900),
        ("Cable Tray", 2900),
        ("Footrest", 4500),
        ("Laptop Stand", 3900),
        ("Keyboard Tray", 9900),
    ];
    let customers = [
        "Nguyen, An",
        "Okafor, Chidi",
        "Garcia, Lucia",
        "Smith, Jordan",
        "Hernandez, Maria",
        "Kowalski, Piotr",
        "Silva, Joao",
        "Tanaka, Yuki",
    ];
    let statuses = ["Paid", "Paid", "Paid", "Shipped", "Pending", "Refunded"];

    let mut out = String::with_capacity(rows as usize * 84 + 128);
    out.push_str("Order ID,Order Date,Region,City,Product,Units,Unit Price,Revenue,Customer,Status\n");
    let mut state: u64 = 0x9E37_79B9_7F4A_7C15;
    let mut next = |modulus: usize| -> usize {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((state >> 33) as usize) % modulus
    };
    for i in 0..rows {
        let region = regions[next(regions.len())];
        let city = region.1[next(region.1.len())];
        let product = products[next(products.len())];
        let units = (next(25) + 1) as u64;
        let price = product.1;
        let revenue = price * units;
        let customer = customers[next(customers.len())];
        let status = statuses[next(statuses.len())];
        let date = format_sample_date(next(730) as u32);
        out.push_str(&format!(
            "ORD-{:07},{date},{},{},{},{units},{}.{:02},{}.{:02},{},{}\n",
            i + 1,
            region.0,
            city,
            product.0,
            price / 100,
            price % 100,
            revenue / 100,
            revenue % 100,
            sample_field(customer),
            status
        ));
    }
    out.into_bytes()
}


// ── T1-1 视图变换（排序 / 多条件筛选 / 列管理） ─────────────────────

/// 视图物化行号索引的安全上限：超过后拒绝内存排序并给出清晰错误，避免 OOM。
pub const VIEW_MAX_ROWS: usize = 5_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum SortDir {
    #[default]
    Asc,
    Desc,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SortSpec {
    pub col: usize,
    #[serde(default)]
    pub dir: SortDir,
    #[serde(default = "default_true")]
    pub numeric_auto: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum FilterLogic {
    #[default]
    And,
    Or,
}

#[derive(Clone, Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewTransform {
    #[serde(default)]
    pub sort: Option<SortSpec>,
    #[serde(default)]
    pub filters: Vec<ColumnFilter>,
    #[serde(default)]
    pub logic: FilterLogic,
    #[serde(default)]
    pub hidden_cols: Vec<usize>,
    #[serde(default)]
    pub col_order: Vec<usize>,
    #[serde(default)]
    pub frozen_cols: usize,
    #[serde(default)]
    pub header_row: u64,
}

impl ViewTransform {
    pub fn has_row_transform(&self) -> bool {
        self.sort.is_some() || !self.filters.is_empty()
    }

    pub fn is_identity(&self) -> bool {
        !self.has_row_transform()
            && self.hidden_cols.is_empty()
            && self.col_order.is_empty()
            && self.frozen_cols == 0
    }

    /// 应用列序（`col_order` 优先，缺失列追加在后）与隐藏列后的可见列索引。
    pub fn effective_columns(&self, columns: usize) -> Vec<usize> {
        if columns == 0 {
            return Vec::new();
        }
        let hidden: HashSet<usize> = self
            .hidden_cols
            .iter()
            .copied()
            .filter(|c| *c < columns)
            .collect();
        let mut order: Vec<usize> = Vec::with_capacity(columns);
        let mut seen: HashSet<usize> = HashSet::new();
        for &c in &self.col_order {
            if c < columns && seen.insert(c) {
                order.push(c);
            }
        }
        for c in 0..columns {
            if seen.insert(c) {
                order.push(c);
            }
        }
        order.retain(|c| !hidden.contains(c));
        order
    }
}

#[derive(Clone, Debug)]
pub struct CompiledFilter {
    rule: ColumnFilter,
    needle_lower: String,
}

impl CompiledFilter {
    pub fn new(rule: &ColumnFilter) -> Self {
        CompiledFilter {
            rule: rule.clone(),
            needle_lower: rule.value.to_lowercase(),
        }
    }

    pub fn matches(&self, record: &[String]) -> bool {
        let value = record.get(self.rule.column).map(String::as_str).unwrap_or("");
        filter_matches_field(value, &self.rule, &self.needle_lower)
    }
}

/// 单行按 AND / OR 组合规则判定是否命中（供单元测试与调用方复用）。
pub fn row_matches_filters(record: &[String], filters: &[ColumnFilter], logic: FilterLogic) -> bool {
    if filters.is_empty() {
        return true;
    }
    let compiled: Vec<CompiledFilter> = filters.iter().map(CompiledFilter::new).collect();
    let results = compiled.iter().map(|f| f.matches(record));
    match logic {
        FilterLogic::And => results.into_iter().all(|v| v),
        FilterLogic::Or => results.into_iter().any(|v| v),
    }
}

struct SortEntry {
    row: u64,
    value_lower: String,
    num: Option<f64>,
}

fn compare_sort_entries(a: &SortEntry, b: &SortEntry, numeric_auto: bool) -> std::cmp::Ordering {
    if numeric_auto {
        match (a.num, b.num) {
            (Some(x), Some(y)) => match x.partial_cmp(&y) {
                Some(order) if order != std::cmp::Ordering::Equal => return order,
                _ => {}
            },
            (Some(_), None) => return std::cmp::Ordering::Less,
            (None, Some(_)) => return std::cmp::Ordering::Greater,
            (None, None) => {}
        }
    }
    a.value_lower.cmp(&b.value_lower)
}

#[derive(Clone, Debug, Default)]
pub struct ViewOutcome {
    pub row_ids: Vec<u64>,
    pub matched: u64,
    pub cancelled: bool,
}

/// 后台流式构建过滤/排序后的原始数据行号列表（`Vec<u64>`）。
/// 无筛选无排序时返回空 `row_ids` 表示恒等视图；取消时 `cancelled = true`。
pub fn build_view(
    data: &[u8],
    index: &IndexState,
    delimiter: u8,
    transform: &ViewTransform,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<ViewOutcome, String> {
    let compiled: Vec<CompiledFilter> =
        transform.filters.iter().map(CompiledFilter::new).collect();
    let logic = transform.logic;
    let has_filters = !compiled.is_empty();
    let sort = transform.sort.as_ref();
    if !has_filters && sort.is_none() {
        return Ok(ViewOutcome {
            row_ids: Vec::new(),
            matched: index.total_rows,
            cancelled: false,
        });
    }
    if index.total_rows > VIEW_MAX_ROWS as u64 {
        return Err("VIEW_TOO_LARGE".to_string());
    }
    let mut ids: Vec<u64> = Vec::new();
    let mut entries: Vec<SortEntry> = Vec::new();
    let mut offset = index.data_offset.min(data.len());
    let mut row = 0u64;
    while row < index.total_rows && offset < data.len() {
        if (row & 0x3FF) == 0 && is_cancelled() {
            return Ok(ViewOutcome {
                row_ids: Vec::new(),
                matched: 0,
                cancelled: true,
            });
        }
        let Some((record, next)) = parse_record(data, offset, delimiter) else {
            break;
        };
        if next <= offset {
            break;
        }
        offset = next;
        if is_blank_record(&record) {
            continue;
        }
        let row_id = row;
        row += 1;
        let matches = if has_filters {
            let mut iter = compiled.iter().map(|f| f.matches(&record));
            match logic {
                FilterLogic::And => iter.all(|v| v),
                FilterLogic::Or => iter.any(|v| v),
            }
        } else {
            true
        };
        if !matches {
            continue;
        }
        if let Some(spec) = sort {
            let raw = record.get(spec.col).map(String::as_str).unwrap_or("");
            let num = if spec.numeric_auto {
                parse_plain_number(raw.trim())
            } else {
                None
            };
            entries.push(SortEntry {
                row: row_id,
                value_lower: raw.to_lowercase(),
                num,
            });
        } else {
            ids.push(row_id);
        }
    }
    if let Some(spec) = sort {
        let numeric_auto = spec.numeric_auto;
        let desc = spec.dir == SortDir::Desc;
        entries.sort_by(|a, b| {
            let a_empty = a.value_lower.is_empty();
            let b_empty = b.value_lower.is_empty();
            if a_empty != b_empty {
                return if a_empty {
                    std::cmp::Ordering::Greater
                } else {
                    std::cmp::Ordering::Less
                };
            }
            let mut order = compare_sort_entries(a, b, numeric_auto);
            if desc {
                order = order.reverse();
            }
            if order == std::cmp::Ordering::Equal {
                a.row.cmp(&b.row)
            } else {
                order
            }
        });
        ids.reserve(entries.len());
        for entry in entries {
            ids.push(entry.row);
        }
    }
    let matched = ids.len() as u64;
    Ok(ViewOutcome {
        row_ids: ids,
        matched,
        cancelled: false,
    })
}

/// 按视图行号映射读取 `[start, start + count)`：`view_ids = None` 即恒等视图。
pub fn get_rows_view(
    data: &[u8],
    index: &IndexState,
    delimiter: u8,
    view_ids: Option<&[u64]>,
    start: u64,
    count: usize,
) -> Vec<Vec<String>> {
    let Some(ids) = view_ids else {
        return get_rows(data, index, delimiter, start, count);
    };
    if count == 0 || start >= ids.len() as u64 {
        return Vec::new();
    }
    let end = start.saturating_add(count as u64).min(ids.len() as u64);
    let mut rows: Vec<Vec<String>> = Vec::with_capacity((end - start) as usize);
    let mut cursor_offset = 0usize;
    let mut cursor_row = u64::MAX;
    for &id in &ids[start as usize..end as usize] {
        let (mut offset, mut row) = if cursor_row == u64::MAX || id < cursor_row || id - cursor_row > 64 {
            locate(index, data.len(), id)
        } else {
            (cursor_offset, cursor_row)
        };
        let mut found: Option<Vec<String>> = None;
        while row <= id && offset < data.len() {
            let Some((record, next)) = parse_record(data, offset, delimiter) else {
                break;
            };
            if next <= offset {
                break;
            }
            offset = next;
            if is_blank_record(&record) {
                continue;
            }
            if row == id {
                found = Some(pad_row(record, index.columns));
                row += 1;
                break;
            }
            row += 1;
        }
        cursor_offset = offset;
        cursor_row = row;
        rows.push(found.unwrap_or_else(|| vec![String::new(); index.columns]));
    }
    rows
}

/// 把当前视图（筛选/排序/列序/隐藏列）流式物化为 UTF-8 CSV 临时文件，
/// 复用现有导出/预检管线以保证精度锁文本、公式加固与分卷逻辑一致。
/// 返回写入的数据行数（不含表头）。
#[allow(clippy::too_many_arguments)]
pub fn materialize_view_csv_file(
    data: &[u8],
    index: &IndexState,
    delimiter: u8,
    transform: &ViewTransform,
    dest: &Path,
    max_rows: Option<u64>,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<u64, String> {
    let columns = transform.effective_columns(index.columns);
    if columns.is_empty() && index.columns > 0 {
        return Err("NO_VISIBLE_COLUMNS".to_string());
    }
    let file = File::create(dest).map_err(|e| format!("IO_ERROR: {e}"))?;
    let mut writer = BufWriter::new(file);
    let header: Vec<String> = columns
        .iter()
        .map(|&c| index.header.get(c).cloned().unwrap_or_default())
        .collect();
    write_csv_row(&mut writer, &header, b',', false).map_err(|e| format!("IO_ERROR: {e}"))?;

    let write_selected = |writer: &mut BufWriter<File>, row: &[String]| -> Result<(), String> {
        let selected: Vec<String> = columns
            .iter()
            .map(|&c| row.get(c).cloned().unwrap_or_default())
            .collect();
        write_csv_row(writer, &selected, b',', false).map_err(|e| format!("IO_ERROR: {e}"))
    };

    let mut written = 0u64;
    if transform.has_row_transform() {
        let outcome = build_view(data, index, delimiter, transform, is_cancelled)?;
        if outcome.cancelled {
            return Err("CANCELLED".to_string());
        }
        let ids = outcome.row_ids;
        let total = ids.len() as u64;
        let mut start = 0u64;
        while start < total {
            if max_rows.is_some_and(|limit| written >= limit) {
                break;
            }
            if is_cancelled() {
                return Err("CANCELLED".to_string());
            }
            let chunk = 1024u64;
            let rows = get_rows_view(data, index, delimiter, Some(&ids), start, chunk as usize);
            if rows.is_empty() {
                break;
            }
            for row in &rows {
                if max_rows.is_some_and(|limit| written >= limit) {
                    break;
                }
                write_selected(&mut writer, row)?;
                written += 1;
            }
            start += rows.len() as u64;
        }
    } else {
        let mut offset = index.data_offset.min(data.len());
        let mut row = 0u64;
        while offset < data.len() {
            if max_rows.is_some_and(|limit| written >= limit) {
                break;
            }
            if (row & 0x3FF) == 0 && is_cancelled() {
                return Err("CANCELLED".to_string());
            }
            let Some((record, next)) = parse_record(data, offset, delimiter) else {
                break;
            };
            if next <= offset {
                break;
            }
            offset = next;
            if is_blank_record(&record) {
                continue;
            }
            let padded = pad_row(record, index.columns);
            row += 1;
            write_selected(&mut writer, &padded)?;
            written += 1;
        }
    }
    writer.flush().map_err(|e| format!("IO_ERROR: {e}"))?;
    Ok(written)
}

// ── T1-2 脏表入口：指定表头行 + 多 Sheet 导出缓存 ───────────────────

/// 从绝对记录号 `header_row`（0 起，跳过空记录）作为真表头重建索引种子。
pub fn build_seed_from_row(
    data: &[u8],
    delimiter: u8,
    header_row: u64,
    limit: Option<u64>,
) -> Result<Seed, String> {
    if data.is_empty() {
        return Err("EMPTY_FILE".to_string());
    }
    let mut scan = 0usize;
    let mut record_idx = 0u64;
    let (header, data_offset) = loop {
        if scan >= data.len() {
            return Err(if header_row == 0 {
                "EMPTY_FILE".to_string()
            } else {
                "INVALID_HEADER_ROW".to_string()
            });
        }
        let Some((row, next)) = parse_record(data, scan, delimiter) else {
            return Err("INVALID_HEADER_ROW".to_string());
        };
        if next <= scan {
            return Err("INVALID_HEADER_ROW".to_string());
        }
        scan = next;
        if is_blank_record(&row) {
            continue;
        }
        if record_idx == header_row {
            break (row, scan);
        }
        record_idx += 1;
    };

    let mut head_rows: Vec<Vec<String>> = Vec::new();
    let mut anchors: Vec<Anchor> = Vec::new();
    let mut total_rows = 0u64;
    let mut warnings = 0u64;
    let mut columns = header.len().max(1);
    let mut offset = data_offset;
    let mut complete = false;
    let mut capped = false;

    loop {
        if offset >= data.len() {
            complete = true;
            break;
        }
        if let Some(cap) = limit {
            if total_rows >= cap {
                if has_more_records(data, offset, delimiter) {
                    capped = true;
                } else {
                    complete = true;
                }
                break;
            }
        }
        if head_rows.len() >= HEAD_ROWS {
            break;
        }
        let record_start = offset;
        let Some((row, next)) = parse_record(data, offset, delimiter) else {
            complete = true;
            break;
        };
        if next <= offset {
            complete = true;
            break;
        }
        offset = next;
        if is_blank_record(&row) {
            continue;
        }
        if total_rows.is_multiple_of(ANCHOR_STRIDE) {
            anchors.push(Anchor {
                row: total_rows,
                offset: record_start as u64,
            });
        }
        if row.len() != header.len() {
            warnings += 1;
        }
        if row.len() > columns {
            columns = row.len();
        }
        total_rows += 1;
        if head_rows.len() < HEAD_ROWS {
            head_rows.push(row);
        }
    }

    Ok(Seed {
        header,
        head_rows,
        anchors,
        total_rows,
        columns,
        warnings,
        complete,
        capped,
        resume_offset: offset,
        resume_row: total_rows,
        data_offset,
    })
}

pub(crate) fn calamine_cell_text(value: &Data) -> String {
    match value {
        Data::Empty => String::new(),
        Data::String(text) => text.clone(),
        Data::Float(v) => {
            if v.fract() == 0.0 && v.abs() < 1e15 {
                format!("{v:.0}")
            } else {
                format!("{v}")
            }
        }
        Data::Int(v) => v.to_string(),
        Data::Bool(v) => {
            if *v {
                "true".to_string()
            } else {
                "false".to_string()
            }
        }
        Data::DateTimeIso(text) => text.clone(),
        Data::DurationIso(text) => text.clone(),
        other => format!("{other:?}"),
    }
}

/// 列出 `.xlsx` / `.xls` 的全部工作表名（保持工作簿顺序）。
pub fn list_workbook_sheets(path: &Path) -> Result<Vec<String>, String> {
    let workbook = calamine::open_workbook_auto(path).map_err(|_| "NOT_XLSX".to_string())?;
    let sheets = workbook.sheet_names();
    if sheets.is_empty() {
        return Err("NO_WORKSHEET".to_string());
    }
    Ok(sheets)
}

/// 把指定工作表（默认第一张）流式转换为 UTF-8 CSV 缓存文件，返回 (全部工作表名, 当前表名)。
/// `xlsx`/`xls` 统一经 calamine 读入后以磁盘缓存 + mmap + 稀疏锚点索引打开，
/// 后续排序/筛选/查找/导出全部复用 CSV 流式管线。
pub fn convert_sheet_to_csv(
    path: &Path,
    sheet: Option<&str>,
    dest: &Path,
) -> Result<(Vec<String>, String), String> {
    let mut workbook = calamine::open_workbook_auto(path).map_err(|_| "NOT_XLSX".to_string())?;
    let sheets = workbook.sheet_names();
    if sheets.is_empty() {
        return Err("NO_WORKSHEET".to_string());
    }
    let active = match sheet {
        Some(name) => {
            if sheets.iter().any(|s| s == name) {
                name.to_string()
            } else {
                return Err("NO_SHEET".to_string());
            }
        }
        None => sheets[0].clone(),
    };
    let range = workbook
        .worksheet_range(&active)
        .map_err(|e| format!("MALFORMED: {e}"))?;
    let (_, start_col) = range.start().unwrap_or((0, 0));
    let (height, width) = range.get_size();
    let pad_cols = start_col as usize;
    let full_width = pad_cols + width;
    if let Some(parent) = dest.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|e| format!("IO_ERROR: {e}"))?;
    }
    let file = File::create(dest).map_err(|e| format!("IO_ERROR: {e}"))?;
    let mut writer = BufWriter::new(file);
    for r in 0..height {
        let mut row: Vec<String> = vec![String::new(); full_width];
        for c in 0..width {
            if let Some(data) = range.get((r, c)) {
                row[pad_cols + c] = calamine_cell_text(data);
            }
        }
        write_csv_row(&mut writer, &row, b',', false).map_err(|e| format!("IO_ERROR: {e}"))?;
    }
    writer.flush().map_err(|e| format!("IO_ERROR: {e}"))?;
    Ok((sheets, active))
}

// ── T1-3 多表合并 / 按列拆表 ────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum MergeAlign {
    #[default]
    UnionByHeader,
    ByPosition,
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeOptions {
    #[serde(default)]
    pub align: MergeAlign,
    #[serde(default)]
    pub include_source: bool,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeResult {
    pub path: String,
    pub files: Vec<String>,
    pub rows: u64,
    pub sources: usize,
    pub bytes: u64,
    pub cancelled: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TableOutFormat {
    Csv,
    Tsv,
    Xlsx,
}

pub fn output_format_for(dest: &Path) -> Result<TableOutFormat, String> {
    let ext = dest
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "csv" => Ok(TableOutFormat::Csv),
        "tsv" | "tab" => Ok(TableOutFormat::Tsv),
        "xlsx" => Ok(TableOutFormat::Xlsx),
        _ => Err("INVALID_FORMAT".to_string()),
    }
}

fn is_xlsx_path(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(ext.as_str(), "xlsx" | "xls")
}

/// 展开文件夹输入为其中的表格文件（非递归，按文件名排序）。
pub fn expand_input_paths(paths: &[PathBuf]) -> Result<Vec<PathBuf>, String> {
    let mut out: Vec<PathBuf> = Vec::new();
    for path in paths {
        if path.is_dir() {
            let mut entries: Vec<PathBuf> = fs::read_dir(path)
                .map_err(|e| format!("IO_ERROR: {e}"))?
                .filter_map(|entry| entry.ok().map(|e| e.path()))
                .filter(|p| {
                    p.is_file()
                        && p.extension()
                            .and_then(|e| e.to_str())
                            .map(|e| e.to_ascii_lowercase())
                            .is_some_and(|e| matches!(e.as_str(), "csv" | "tsv" | "tab" | "xlsx" | "xls"))
                })
                .collect();
            entries.sort();
            out.extend(entries);
        } else {
            out.push(path.clone());
        }
    }
    if out.is_empty() {
        return Err("NO_INPUTS".to_string());
    }
    Ok(out)
}

enum TableInput {
    Delimited {
        source: Source,
        offset: usize,
        delimiter: u8,
    },
    Memory {
        rows: std::vec::IntoIter<Vec<String>>,
    },
}

impl TableInput {
    fn open(path: &Path, cache_dir: &Path, job: u64) -> Result<(Vec<String>, Self), String> {
        if is_xlsx_path(path) {
            let mut workbook =
                calamine::open_workbook_auto(path).map_err(|_| "NOT_XLSX".to_string())?;
            let range = workbook
                .worksheet_range_at(0)
                .ok_or_else(|| "NO_WORKSHEET".to_string())?
                .map_err(|e| format!("MALFORMED: {e}"))?;
            let (_, start_col) = range.start().unwrap_or((0, 0));
            let (height, width) = range.get_size();
            let pad_cols = start_col as usize;
            let mut rows: Vec<Vec<String>> = Vec::with_capacity(height);
            for r in 0..height {
                let mut row: Vec<String> = vec![String::new(); pad_cols + width];
                for c in 0..width {
                    if let Some(data) = range.get((r, c)) {
                        row[pad_cols + c] = calamine_cell_text(data);
                    }
                }
                rows.push(row);
            }
            let mut iter = rows.into_iter();
            let header = iter.next().unwrap_or_default();
            return Ok((header, TableInput::Memory { rows: iter }));
        }
        let source = prepare_source(path, None, None, cache_dir, job)?;
        let data = source.data();
        let (header, offset) = parse_record(data, 0, source.delimiter)
            .ok_or_else(|| "EMPTY_FILE".to_string())?;
        let delimiter = source.delimiter;
        Ok((
            header,
            TableInput::Delimited {
                source,
                offset,
                delimiter,
            },
        ))
    }

    fn next_row(&mut self) -> Option<Vec<String>> {
        match self {
            TableInput::Memory { rows } => rows.next(),
            TableInput::Delimited {
                source,
                offset,
                delimiter,
            } => {
                let data = source.data();
                loop {
                    if *offset >= data.len() {
                        return None;
                    }
                    let (record, next) = parse_record(data, *offset, *delimiter)?;
                    if next <= *offset {
                        return None;
                    }
                    *offset = next;
                    if is_blank_record(&record) {
                        continue;
                    }
                    return Some(record);
                }
            }
        }
    }
}

/// 多表合并：支持混选 CSV/TSV/XLSX/XLS，按表头并集或按列位置对齐，可选 `_source_file`。
/// 流式写入临时 CSV 后复用现有 CSV/XLSX 导出（含精度锁文本、公式加固、超百万行分卷与回读校验）。
pub fn merge_tables(
    paths: &[PathBuf],
    dest: &Path,
    opts: &MergeOptions,
    cache_dir: &Path,
    job: u64,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<MergeResult, String> {
    if paths.is_empty() {
        return Err("NO_INPUTS".to_string());
    }
    let format = output_format_for(dest)?;
    fs::create_dir_all(cache_dir).map_err(|e| format!("IO_ERROR: {e}"))?;
    let work_dir = cache_dir.join(format!("merge-{job}"));
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).map_err(|e| format!("IO_ERROR: {e}"))?;
    let tmp_csv = work_dir.join("merged.csv");

    let result = (|| -> Result<MergeResult, String> {
        // 第一遍：读取各文件表头，决定并集列 / 最大列数。
        let mut headers: Vec<Vec<String>> = Vec::with_capacity(paths.len());
        for path in paths {
            if is_cancelled() {
                return Ok(MergeResult {
                    path: dest.to_string_lossy().into_owned(),
                    files: Vec::new(),
                    rows: 0,
                    sources: paths.len(),
                    bytes: 0,
                    cancelled: true,
                });
            }
            let (header, _input) = TableInput::open(path, cache_dir, job)?;
            headers.push(header);
        }
        let union_header: Vec<String> = match opts.align {
            MergeAlign::UnionByHeader => {
                let mut seen: HashSet<String> = HashSet::new();
                let mut out: Vec<String> = Vec::new();
                for header in &headers {
                    for name in header {
                        if seen.insert(name.clone()) {
                            out.push(name.clone());
                        }
                    }
                }
                out
            }
            MergeAlign::ByPosition => {
                let max_cols = headers.iter().map(|h| h.len()).max().unwrap_or(0);
                let mut out = headers.first().cloned().unwrap_or_default();
                out.resize(max_cols, String::new());
                out
            }
        };
        let mut out_header = union_header.clone();
        if opts.include_source {
            out_header.push("_source_file".to_string());
        }

        let file = File::create(&tmp_csv).map_err(|e| format!("IO_ERROR: {e}"))?;
        let mut writer = BufWriter::new(file);
        write_csv_row(&mut writer, &out_header, b',', false)
            .map_err(|e| format!("IO_ERROR: {e}"))?;
        let ncols = union_header.len();
        let mut total_rows = 0u64;
        for path in paths {
            if is_cancelled() {
                break;
            }
            let (header, mut input) = TableInput::open(path, cache_dir, job)?;
            let source_name = path
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            let field_map: Vec<usize> = match opts.align {
                MergeAlign::UnionByHeader => {
                    let index_map: std::collections::HashMap<&str, usize> = union_header
                        .iter()
                        .enumerate()
                        .map(|(i, name)| (name.as_str(), i))
                        .collect();
                    header
                        .iter()
                        .map(|name| index_map.get(name.as_str()).copied().unwrap_or(usize::MAX))
                        .collect()
                }
                MergeAlign::ByPosition => (0..ncols).collect(),
            };
            while let Some(row) = input.next_row() {
                if (total_rows & 0x3FF) == 0 && is_cancelled() {
                    break;
                }
                let mut out = vec![String::new(); ncols];
                match opts.align {
                    MergeAlign::UnionByHeader => {
                        for (src_col, target) in field_map.iter().enumerate() {
                            if *target != usize::MAX && *target < ncols {
                                if let Some(value) = row.get(src_col) {
                                    out[*target] = value.clone();
                                }
                            }
                        }
                    }
                    MergeAlign::ByPosition => {
                        let take = row.len().min(ncols);
                        out[..take].clone_from_slice(&row[..take]);
                    }
                }
                if opts.include_source {
                    out.push(source_name.clone());
                }
                write_csv_row(&mut writer, &out, b',', false)
                    .map_err(|e| format!("IO_ERROR: {e}"))?;
                total_rows += 1;
            }
            if is_cancelled() {
                break;
            }
        }
        writer.flush().map_err(|e| format!("IO_ERROR: {e}"))?;
        if is_cancelled() {
            return Ok(MergeResult {
                path: dest.to_string_lossy().into_owned(),
                files: Vec::new(),
                rows: 0,
                sources: paths.len(),
                bytes: 0,
                cancelled: true,
            });
        }
        let out = {
            let source = prepare_source(&tmp_csv, Some("utf-8"), Some(b','), cache_dir, job)?;
            match format {
                TableOutFormat::Csv | TableOutFormat::Tsv => {
                    let delim = if format == TableOutFormat::Tsv {
                        b'\t'
                    } else {
                        b','
                    };
                    export_csv(source.data(), b',', dest, delim, true, None, true)?
                }
                TableOutFormat::Xlsx => {
                    export_xlsx(source.data(), b',', dest, true, None, &[], None)?
                }
            }
        };
        let files = if out.files.is_empty() {
            vec![out.path.clone()]
        } else {
            out.files.clone()
        };
        Ok(MergeResult {
            path: out.path,
            files,
            rows: out.rows,
            sources: paths.len(),
            bytes: out.bytes,
            cancelled: false,
        })
    })();
    let _ = fs::remove_dir_all(&work_dir);
    result
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum SplitFormat {
    #[default]
    Csv,
    Xlsx,
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitOptions {
    #[serde(default)]
    pub format: SplitFormat,
    #[serde(default)]
    pub confirmed: bool,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitResult {
    pub out_dir: String,
    pub files: Vec<String>,
    pub file_count: usize,
    pub rows: u64,
    pub skipped_empty: u64,
    pub cancelled: bool,
}

/// 清洗文件名非法字符 `/\:*?"<>|` 与控制字符，并处理 Windows 保留名与长度上限。
pub fn safe_group_filename(value: &str, fallback: &str) -> String {
    let mut out = String::new();
    for ch in value.chars() {
        let bad = matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            || ch.is_control();
        out.push(if bad { '_' } else { ch });
    }
    let trimmed = out.trim().trim_matches('.').trim().to_string();
    let mut name = if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    };
    let upper = name.to_ascii_uppercase();
    let reserved = matches!(
        upper.as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
            | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    );
    if reserved || upper.is_empty() {
        name = format!("{fallback}_");
    }
    if name.chars().count() > 80 {
        name = name.chars().take(80).collect();
    }
    name
}

fn unique_group_filename(base: &str, ext: &str, used: &mut HashSet<String>) -> String {
    let first = format!("{base}.{ext}");
    if used.insert(first.to_lowercase()) {
        return first;
    }
    let mut n = 2usize;
    loop {
        let candidate = format!("{base}-{n}.{ext}");
        if used.insert(candidate.to_lowercase()) {
            return candidate;
        }
        n += 1;
    }
}

const SPLIT_MAX_OPEN_FILES: usize = 16;

struct LruWriters {
    limit: usize,
    writers: std::collections::HashMap<usize, BufWriter<File>>,
    order: std::collections::VecDeque<usize>,
}

impl LruWriters {
    fn new(limit: usize) -> Self {
        LruWriters {
            limit: limit.max(1),
            writers: std::collections::HashMap::new(),
            order: std::collections::VecDeque::new(),
        }
    }

    #[allow(clippy::map_entry)]
    fn write_row(
        &mut self,
        group: usize,
        path: &Path,
        first_time: bool,
        header: &[String],
        row: &[String],
        formula_guard: bool,
    ) -> Result<(), String> {
        if !self.writers.contains_key(&group) {
            if self.writers.len() >= self.limit {
                if let Some(old) = self.order.pop_front() {
                    if let Some(mut writer) = self.writers.remove(&old) {
                        writer.flush().map_err(|e| format!("IO_ERROR: {e}"))?;
                    }
                }
            }
            let file = if first_time {
                File::create(path).map_err(|e| format!("IO_ERROR: {e}"))?
            } else {
                std::fs::OpenOptions::new()
                    .append(true)
                    .open(path)
                    .map_err(|e| format!("IO_ERROR: {e}"))?
            };
            let mut writer = BufWriter::new(file);
            if first_time {
                write_csv_row(&mut writer, header, b',', formula_guard)
                    .map_err(|e| format!("IO_ERROR: {e}"))?;
            }
            self.writers.insert(group, writer);
        } else if let Some(pos) = self.order.iter().position(|g| *g == group) {
            self.order.remove(pos);
        }
        self.order.push_back(group);
        let writer = self
            .writers
            .get_mut(&group)
            .ok_or_else(|| "IO_ERROR: writer missing".to_string())?;
        write_csv_row(writer, row, b',', formula_guard).map_err(|e| format!("IO_ERROR: {e}"))
    }

    fn finish(&mut self) -> Result<(), String> {
        for (_, mut writer) in self.writers.drain() {
            writer.flush().map_err(|e| format!("IO_ERROR: {e}"))?;
        }
        self.order.clear();
        Ok(())
    }
}

/// 按指定列的值流式分桶写出独立文件：
/// 预扫描唯一值数量，超过 500 个且未确认时返回 `SPLIT_TOO_MANY_GROUPS: N`；
/// LRU 文件句柄池（16 个）防止小基数大文件场景触发 EMFILE；
/// 每个分表保留完整表头、公式加固，XLSX 输出复用 `export_xlsx` 精度锁文本与分卷校验。
#[allow(clippy::too_many_arguments)]
pub fn split_table_by_column(
    data: &[u8],
    index: &IndexState,
    delimiter: u8,
    column: usize,
    out_dir: &Path,
    opts: &SplitOptions,
    cache_dir: &Path,
    job: u64,
    parent_modes: Option<&[ColumnType]>,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<SplitResult, String> {
    if data.is_empty() {
        return Err("EMPTY_FILE".to_string());
    }
    if column >= index.columns {
        return Err("INVALID_COLUMN".to_string());
    }
    let header = index.header.clone();
    let mut group_index: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    let mut values: Vec<String> = Vec::new();
    let mut skipped_empty = 0u64;

    // 第一遍：基数保护预扫描。
    {
        let mut offset = index.data_offset.min(data.len());
        let mut row = 0u64;
        // 索引可能只是 HEAD_ROWS 预览种子（后台续扫未完成），分表按真实文件流式扫到底。
        while offset < data.len() {
            if (row & 0x3FF) == 0 && is_cancelled() {
                return Ok(SplitResult {
                    out_dir: out_dir.to_string_lossy().into_owned(),
                    files: Vec::new(),
                    file_count: 0,
                    rows: 0,
                    skipped_empty: 0,
                    cancelled: true,
                });
            }
            let Some((record, next)) = parse_record(data, offset, delimiter) else {
                break;
            };
            if next <= offset {
                break;
            }
            offset = next;
            if is_blank_record(&record) {
                continue;
            }
            row += 1;
            let value = record.get(column).map(String::as_str).unwrap_or("");
            if value.is_empty() {
                skipped_empty += 1;
                continue;
            }
            if let Some(&idx) = group_index.get(value) {
                let _ = idx;
            } else {
                if values.len() >= 500 && !opts.confirmed {
                    return Err(format!("SPLIT_TOO_MANY_GROUPS: {}", values.len() + 1));
                }
                let idx = values.len();
                group_index.insert(value.to_string(), idx);
                values.push(value.to_string());
            }
        }
    }

    fs::create_dir_all(out_dir).map_err(|e| format!("IO_ERROR: {e}"))?;
    fs::create_dir_all(cache_dir).map_err(|e| format!("IO_ERROR: {e}"))?;
    let ext = if opts.format == SplitFormat::Xlsx {
        "xlsx"
    } else {
        "csv"
    };
    let tmp_dir = out_dir.join(format!(".rocktier-split-tmp-{}-{job}", std::process::id()));
    if opts.format == SplitFormat::Xlsx {
        let _ = fs::remove_dir_all(&tmp_dir);
        fs::create_dir_all(&tmp_dir).map_err(|e| format!("IO_ERROR: {e}"))?;
    }
    let mut used: HashSet<String> = HashSet::new();
    let mut final_paths: Vec<PathBuf> = Vec::with_capacity(values.len());
    let mut write_paths: Vec<PathBuf> = Vec::with_capacity(values.len());
    for (i, value) in values.iter().enumerate() {
        let base = safe_group_filename(value, "group");
        let file_name = unique_group_filename(&base, ext, &mut used);
        let final_path = out_dir.join(&file_name);
        let write_path = if opts.format == SplitFormat::Xlsx {
            tmp_dir.join(format!("g{i}.csv"))
        } else {
            final_path.clone()
        };
        final_paths.push(final_path);
        write_paths.push(write_path);
    }
    let mut created: Vec<bool> = vec![false; values.len()];
    let mut written_rows = 0u64;
    let mut cancelled = false;
    let mut writers = LruWriters::new(SPLIT_MAX_OPEN_FILES);

    let write_result = (|| -> Result<(), String> {
        let mut offset = index.data_offset.min(data.len());
        let mut row = 0u64;
        // 索引可能只是 HEAD_ROWS 预览种子（后台续扫未完成），分表按真实文件流式扫到底。
        while offset < data.len() {
            if (row & 0x3FF) == 0 && is_cancelled() {
                cancelled = true;
                break;
            }
            let Some((record, next)) = parse_record(data, offset, delimiter) else {
                break;
            };
            if next <= offset {
                break;
            }
            offset = next;
            if is_blank_record(&record) {
                continue;
            }
            row += 1;
            let value = record.get(column).map(String::as_str).unwrap_or("");
            if value.is_empty() {
                continue;
            }
            let Some(&gi) = group_index.get(value) else {
                continue;
            };
            let first = !created[gi];
            let mut padded = record;
            padded.resize(index.columns, String::new());
            writers.write_row(
                gi,
                &write_paths[gi],
                first,
                &header,
                &padded,
                opts.format == SplitFormat::Csv,
            )?;
            if first {
                created[gi] = true;
            }
            written_rows += 1;
        }
        writers.finish()
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_dir_all(&tmp_dir);
        return Err(error);
    }

    let mut files: Vec<String> = Vec::new();
    if cancelled {
        let _ = fs::remove_dir_all(&tmp_dir);
        return Ok(SplitResult {
            out_dir: out_dir.to_string_lossy().into_owned(),
            files,
            file_count: 0,
            rows: written_rows,
            skipped_empty,
            cancelled: true,
        });
    }
    match opts.format {
        SplitFormat::Csv => {
            for (i, path) in final_paths.iter().enumerate() {
                if created[i] {
                    files.push(path.to_string_lossy().into_owned());
                }
            }
        }
        SplitFormat::Xlsx => {
            let mut failed: Option<String> = None;
            for (i, path) in final_paths.iter().enumerate() {
                if !created[i] {
                    continue;
                }
                if is_cancelled() {
                    cancelled = true;
                    break;
                }
                let tmp_csv = &write_paths[i];
                let outcome = (|| -> Result<ExportResult, String> {
                    let source = prepare_source(
                        tmp_csv,
                        Some("utf-8"),
                        Some(b','),
                        cache_dir,
                        job.saturating_add(i as u64 + 1),
                    )?;
                    export_xlsx(source.data(), b',', path, true, None, &[], parent_modes)
                })();
                match outcome {
                    Ok(res) => {
                        if res.files.is_empty() {
                            files.push(res.path);
                        } else {
                            files.extend(res.files);
                        }
                    }
                    Err(error) => {
                        failed = Some(error);
                        break;
                    }
                }
            }
            let _ = fs::remove_dir_all(&tmp_dir);
            if let Some(error) = failed {
                return Err(error);
            }
        }
    }
    Ok(SplitResult {
        out_dir: out_dir.to_string_lossy().into_owned(),
        file_count: files.len(),
        files,
        rows: written_rows,
        skipped_empty,
        cancelled,
    })
}

// ── T2-1 主键级双表 Diff ────────────────────────────────────────────

/// 主键索引的键数上限。超了直接报错而不是静默丢行：漏行的审计件比失败的审计件危险得多，
/// 用户应先筛出要比的区间再比。
pub const DIFF_MAX_KEYS: usize = 4_000_000;
/// Diff 明细（以及由其生成的审计件）保留上限。增删改计数始终精确，只有明细在此截断。
pub const DIFF_MAX_DETAILS: usize = 500_000;
/// 主键推荐扫描的数据行数。
pub const DIFF_KEY_SAMPLE_ROWS: u64 = 50_000;
/// 组合主键最多几列，再多就该用户自己确认语义了。
pub const DIFF_MAX_KEY_COLUMNS: usize = 2;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffMode {
    /// 按主键匹配，无视行序。
    #[default]
    Keyed,
    /// 没有可用主键时按行号顺序逐行比对。
    RowOrder,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DiffKind {
    Added,
    Removed,
    Modified,
}

#[derive(Clone, Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffOptions {
    #[serde(default)]
    pub mode: DiffMode,
    /// 主键列名（两侧按同名列解析，1–2 列）；`row_order` 模式忽略。
    #[serde(default)]
    pub key_columns: Vec<String>,
    /// 比较时忽略大小写（`ignore_case` 同时作用于主键与取值）。
    #[serde(default)]
    pub ignore_case: bool,
}

/// 一个变动单元格的对照，`delta` / `pct_change` 仅在新旧值都是安全数字时给出。
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffCell {
    pub column: usize,
    pub name: String,
    pub old: String,
    pub new: String,
    pub delta: Option<f64>,
    pub pct_change: Option<f64>,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffRow {
    pub kind: DiffKind,
    pub key: String,
    pub left_row: Option<u64>,
    pub right_row: Option<u64>,
    /// 按 `DiffReport::columns` 对齐的展示值：Removed/Modified 取左表，Added 取右表。
    pub values: Vec<String>,
    /// 仅 Modified 非空。
    pub cells: Vec<DiffCell>,
}

/// 数值列在改动行上的合计变动，用于审计件摘要页。
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffTotal {
    pub column: usize,
    pub name: String,
    pub old_sum: f64,
    pub new_sum: f64,
    pub delta: f64,
}

#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffReport {
    pub mode: DiffMode,
    /// 参与比较的列（左右同名列，按左表顺序）。
    pub columns: Vec<String>,
    pub key_columns: Vec<String>,
    pub left_name: String,
    pub right_name: String,
    pub left_rows: u64,
    pub right_rows: u64,
    pub added: u64,
    pub removed: u64,
    pub modified: u64,
    pub unchanged: u64,
    /// 左表主键重复的数据行数（同键只比第一次出现的那行）。
    pub duplicate_keys_left: u64,
    /// 右表里命中左表已有键的重复行数。
    pub duplicate_keys_right: u64,
    pub columns_only_left: Vec<String>,
    pub columns_only_right: Vec<String>,
    pub rows: Vec<DiffRow>,
    pub details_truncated: bool,
    /// 试用态只比对了前 `FREE_ROW_LIMIT` 行，之后的行没有参与比较。
    pub preview_limited: bool,
    pub cancelled: bool,
    pub numeric_totals: Vec<DiffTotal>,
}

/// 差异概览：计数与列信息，不含行明细。整份报告可达数十万行，明细走 `DiffReport::page`。
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSummary {
    pub mode: DiffMode,
    pub columns: Vec<String>,
    pub key_columns: Vec<String>,
    pub left_name: String,
    pub right_name: String,
    pub left_rows: u64,
    pub right_rows: u64,
    pub added: u64,
    pub removed: u64,
    pub modified: u64,
    pub unchanged: u64,
    pub duplicate_keys_left: u64,
    pub duplicate_keys_right: u64,
    pub columns_only_left: Vec<String>,
    pub columns_only_right: Vec<String>,
    pub detail_rows: u64,
    pub details_truncated: bool,
    pub preview_limited: bool,
    pub cancelled: bool,
    pub numeric_totals: Vec<DiffTotal>,
}

impl DiffReport {
    pub fn summary(&self) -> DiffSummary {
        DiffSummary {
            mode: self.mode,
            columns: self.columns.clone(),
            key_columns: self.key_columns.clone(),
            left_name: self.left_name.clone(),
            right_name: self.right_name.clone(),
            left_rows: self.left_rows,
            right_rows: self.right_rows,
            added: self.added,
            removed: self.removed,
            modified: self.modified,
            unchanged: self.unchanged,
            duplicate_keys_left: self.duplicate_keys_left,
            duplicate_keys_right: self.duplicate_keys_right,
            columns_only_left: self.columns_only_left.clone(),
            columns_only_right: self.columns_only_right.clone(),
            detail_rows: self.rows.len() as u64,
            details_truncated: self.details_truncated,
            preview_limited: self.preview_limited,
            cancelled: self.cancelled,
            numeric_totals: self.numeric_totals.clone(),
        }
    }

    pub fn page(&self, start: u64, count: usize) -> Vec<DiffRow> {
        self.rows
            .iter()
            .skip(start as usize)
            .take(count)
            .cloned()
            .collect()
    }
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffKeySuggestion {
    pub column: String,
    /// 采样行内的唯一率（0.0–1.0）。
    pub uniqueness: f64,
    pub sampled_rows: u64,
    pub empty_values: u64,
}

/// 对齐后的列映射：只比两边都有的同名列，孤儿列如实报出而不是硬凑位置。
struct DiffLayout {
    /// `(左列下标, 右列下标)`，按左表顺序。
    pairs: Vec<(usize, usize)>,
    names: Vec<String>,
    only_left: Vec<String>,
    only_right: Vec<String>,
}

impl DiffLayout {
    fn build(left: &[String], right: &[String]) -> Self {
        let norm = |name: &str| name.trim().to_ascii_lowercase();
        let mut right_index: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();
        for (i, name) in right.iter().enumerate() {
            right_index.entry(norm(name)).or_insert(i);
        }
        let mut pairs = Vec::new();
        let mut names = Vec::new();
        let mut only_left = Vec::new();
        let mut used_right: HashSet<usize> = HashSet::new();
        for (i, name) in left.iter().enumerate() {
            match right_index.get(&norm(name)) {
                Some(&r) => {
                    pairs.push((i, r));
                    names.push(name.clone());
                    used_right.insert(r);
                }
                None => only_left.push(name.clone()),
            }
        }
        let only_right = right
            .iter()
            .enumerate()
            .filter(|(i, _)| !used_right.contains(i))
            .map(|(_, name)| name.clone())
            .collect();
        Self {
            pairs,
            names,
            only_left,
            only_right,
        }
    }
}

fn project(row: &[String], cols: &[usize]) -> Vec<String> {
    cols.iter()
        .map(|&c| row.get(c).cloned().unwrap_or_default())
        .collect()
}

/// 数值归一：把 `1250.50` 与 `1250.5` 这类同值不同写的纯数字折叠成同一文本。
/// 只接受 `is_plain_number`（排除前导零编号、超 15 位有效数字与科学计数法），
/// 非纯数字返回 `None`，编号/日期等文本列不会被误合并。
fn canonical_number(value: &str) -> Option<String> {
    let text = value.trim();
    if !is_plain_number(text) {
        return None;
    }
    let (negative, body) = match text.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let (int_part, frac_part) = match body.split_once('.') {
        Some((int_part, frac_part)) => (int_part, frac_part),
        None => (body, ""),
    };
    let frac = frac_part.trim_end_matches('0');
    let is_zero = int_part == "0" && frac.is_empty();
    let mut out = String::with_capacity(text.len());
    if negative && !is_zero {
        out.push('-');
    }
    out.push_str(int_part);
    if !frac.is_empty() {
        out.push('.');
        out.push_str(frac);
    }
    Some(out)
}

/// 比对 / 指纹 / 主键匹配用的规范文本：纯数字按数值归一，其余只去首尾空白。
fn canonical_for_compare(value: &str) -> std::borrow::Cow<'_, str> {
    match canonical_number(value) {
        Some(normalized) => std::borrow::Cow::Owned(normalized),
        None => std::borrow::Cow::Borrowed(value.trim()),
    }
}

fn join_key(cells: &[String], positions: &[usize], ignore_case: bool) -> String {
    let mut out = String::new();
    for (i, &p) in positions.iter().enumerate() {
        if i > 0 {
            out.push('\u{1f}');
        }
        let raw = cells.get(p).map(String::as_str).unwrap_or("");
        let piece = canonical_for_compare(raw);
        if ignore_case {
            out.push_str(&piece.to_ascii_lowercase());
        } else {
            out.push_str(&piece);
        }
    }
    out
}

/// 展示用主键：保留原始大小写与数字写法，不受「忽略大小写」开关影响。
fn join_key_display(cells: &[String], positions: &[usize]) -> String {
    let mut out = String::new();
    for (i, &p) in positions.iter().enumerate() {
        if i > 0 {
            out.push('\u{1f}');
        }
        out.push_str(cells.get(p).map(String::as_str).unwrap_or("").trim());
    }
    out
}

/// FNV-1a 64：只为判断「这行的值变没变」，不参与业务输出，碰撞后果是把改动行误判为未变，
/// 因此把整行内容也计入而不是只计长度。
fn fingerprint(cells: &[String], ignore_case: bool) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for value in cells {
        let piece = canonical_for_compare(value);
        for &byte in piece.as_bytes() {
            let b = if ignore_case {
                byte.to_ascii_lowercase()
            } else {
                byte
            };
            hash ^= u64::from(b);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        hash ^= 0x1f;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn signed_delta(old: &str, new: &str) -> (Option<f64>, Option<f64>) {
    let (Some(a), Some(b)) = (parse_plain_number(old), parse_plain_number(new)) else {
        return (None, None);
    };
    let delta = b - a;
    let pct = if a.abs() > f64::EPSILON {
        Some(delta / a * 100.0)
    } else {
        None
    };
    (Some(delta), pct)
}

fn diff_cells(
    old: &[String],
    fresh: &[String],
    names: &[String],
    ignore_case: bool,
) -> Vec<DiffCell> {
    let mut out = Vec::new();
    for (i, name) in names.iter().enumerate() {
        let a = old.get(i).map(String::as_str).unwrap_or("");
        let b = fresh.get(i).map(String::as_str).unwrap_or("");
        let a_norm = canonical_for_compare(a);
        let b_norm = canonical_for_compare(b);
        let same = if ignore_case {
            a_norm.eq_ignore_ascii_case(b_norm.as_ref())
        } else {
            a_norm == b_norm
        };
        if same {
            continue;
        }
        let (delta, pct_change) = signed_delta(a, b);
        out.push(DiffCell {
            column: i,
            name: name.clone(),
            old: a.to_string(),
            new: b.to_string(),
            delta,
            pct_change,
        });
    }
    out
}

fn file_label(path: &Path) -> String {
    path.file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

/// 双表 Diff。`jobs` 是左右各自的缓存位号：非 UTF-8 文件会在 `cache_dir` 落一份转码缓存，
/// 两侧共用一个位号会互相覆盖。
pub fn diff_tables(
    left: &Path,
    right: &Path,
    opts: &DiffOptions,
    cache_dir: &Path,
    jobs: [u64; 2],
    row_cap: Option<u64>,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<DiffReport, String> {
    let (left_header, left_first) = TableInput::open(left, cache_dir, jobs[0])?;
    let (right_header, right_first) = TableInput::open(right, cache_dir, jobs[1])?;

    let layout = DiffLayout::build(&left_header, &right_header);
    if layout.pairs.is_empty() {
        return Err("NO_COMMON_COLUMNS".to_string());
    }
    let left_cols: Vec<usize> = layout.pairs.iter().map(|&(l, _)| l).collect();
    let right_cols: Vec<usize> = layout.pairs.iter().map(|&(_, r)| r).collect();

    let mut report = DiffReport {
        mode: opts.mode,
        columns: layout.names.clone(),
        key_columns: opts.key_columns.clone(),
        left_name: file_label(left),
        right_name: file_label(right),
        columns_only_left: layout.only_left.clone(),
        columns_only_right: layout.only_right.clone(),
        preview_limited: row_cap.is_some(),
        ..DiffReport::default()
    };

    match opts.mode {
        DiffMode::RowOrder => {
            let mut left_input = left_first;
            let mut right_input = right_first;
            let mut index = 0u64;
            loop {
                if row_cap.is_some_and(|cap| index >= cap) {
                    break;
                }
                if (index & 0x3FF) == 0 && is_cancelled() {
                    report.cancelled = true;
                    break;
                }
                let l = left_input.next_row();
                let r = right_input.next_row();
                match (&l, &r) {
                    (None, None) => break,
                    (Some(lr), Some(rr)) => {
                        let a = project(lr, &left_cols);
                        let b = project(rr, &right_cols);
                        let cells = diff_cells(&a, &b, &layout.names, opts.ignore_case);
                        if cells.is_empty() {
                            report.unchanged += 1;
                        } else {
                            report.modified += 1;
                            accumulate_totals(&mut report, &cells);
                            push_row(&mut report, DiffRow {
                                kind: DiffKind::Modified,
                                key: String::new(),
                                left_row: Some(index),
                                right_row: Some(index),
                                values: a,
                                cells,
                            });
                        }
                    }
                    (Some(lr), None) => {
                        let a = project(lr, &left_cols);
                        report.removed += 1;
                        push_row(&mut report, DiffRow {
                            kind: DiffKind::Removed,
                            key: String::new(),
                            left_row: Some(index),
                            right_row: None,
                            values: a,
                            cells: Vec::new(),
                        });
                    }
                    (None, Some(rr)) => {
                        let b = project(rr, &right_cols);
                        report.added += 1;
                        push_row(&mut report, DiffRow {
                            kind: DiffKind::Added,
                            key: String::new(),
                            left_row: None,
                            right_row: Some(index),
                            values: b,
                            cells: Vec::new(),
                        });
                    }
                }
                if l.is_some() {
                    report.left_rows += 1;
                }
                if r.is_some() {
                    report.right_rows += 1;
                }
                index += 1;
            }
        }
        DiffMode::Keyed => {
            let key_positions = resolve_key_positions(&opts.key_columns, &layout.names)?;
            let mut left_input = left_first;
            // 键 -> (左表行号, 整行指纹)。左表行号用于第三趟回读原值，指纹避免回读。
            let mut index: std::collections::HashMap<String, (u64, u64)> =
                std::collections::HashMap::new();
            let mut ordinal = 0u64;
            while let Some(row) = left_input.next_row() {
                if row_cap.is_some_and(|cap| ordinal >= cap) {
                    break;
                }
                if (ordinal & 0x3FF) == 0 && is_cancelled() {
                    report.cancelled = true;
                    break;
                }
                let cells = project(&row, &left_cols);
                let key = join_key(&cells, &key_positions, opts.ignore_case);
                let fp = fingerprint(&cells, opts.ignore_case);
                match index.entry(key) {
                    std::collections::hash_map::Entry::Vacant(slot) => {
                        slot.insert((ordinal, fp));
                    }
                    std::collections::hash_map::Entry::Occupied(_) => {
                        report.duplicate_keys_left += 1;
                    }
                }
                ordinal += 1;
            }
            if index.len() > DIFF_MAX_KEYS {
                return Err("DIFF_TOO_LARGE".to_string());
            }
            report.left_rows = ordinal;
            drop(left_input);
            if report.cancelled {
                return Ok(report);
            }

            let mut matched = vec![false; ordinal as usize];
            // 左行号 -> (右行号, 右表值)：第三趟回读左表原值时配对，避免再扫一遍右表。
            let mut pending: std::collections::HashMap<u64, (u64, Vec<String>)> =
                std::collections::HashMap::new();
            let mut right_input = right_first;
            let mut right_ordinal = 0u64;
            while let Some(row) = right_input.next_row() {
                if row_cap.is_some_and(|cap| right_ordinal >= cap) {
                    break;
                }
                if (right_ordinal & 0x3FF) == 0 && is_cancelled() {
                    report.cancelled = true;
                    break;
                }
                let cells = project(&row, &right_cols);
                let key = join_key(&cells, &key_positions, opts.ignore_case);
                let fp = fingerprint(&cells, opts.ignore_case);
                match index.get_mut(&key) {
                    Some((left_row, left_fp)) => {
                        if matched[*left_row as usize] {
                            report.duplicate_keys_right += 1;
                        } else {
                            matched[*left_row as usize] = true;
                            if *left_fp == fp {
                                report.unchanged += 1;
                            } else {
                                report.modified += 1;
                                if pending.len() < DIFF_MAX_DETAILS {
                                    pending.insert(*left_row, (right_ordinal, cells));
                                } else {
                                    report.details_truncated = true;
                                }
                            }
                        }
                    }
                    None => {
                        report.added += 1;
                        let display_key = join_key_display(&cells, &key_positions);
                        push_row(
                            &mut report,
                            DiffRow {
                                kind: DiffKind::Added,
                                key: display_key,
                                left_row: None,
                                right_row: Some(right_ordinal),
                                values: cells,
                                cells: Vec::new(),
                            },
                        );
                    }
                }
                report.right_rows += 1;
                right_ordinal += 1;
            }
            drop(right_input);
            if report.cancelled {
                return Ok(report);
            }

            let (_, mut left_again) = TableInput::open(left, cache_dir, jobs[0])?;
            let mut ordinal = 0u64;
            while let Some(row) = left_again.next_row() {
                if row_cap.is_some_and(|cap| ordinal >= cap) {
                    break;
                }
                if (ordinal & 0x3FF) == 0 && is_cancelled() {
                    report.cancelled = true;
                    break;
                }
                let cells = project(&row, &left_cols);
                if !matched[ordinal as usize] {
                    let key = join_key_display(&cells, &key_positions);
                    report.removed += 1;
                    push_row(
                        &mut report,
                        DiffRow {
                            kind: DiffKind::Removed,
                            key,
                            left_row: Some(ordinal),
                            right_row: None,
                            values: cells,
                            cells: Vec::new(),
                        },
                    );
                } else if let Some((right_row, right_cells)) = pending.get(&ordinal) {
                    let key = join_key_display(&cells, &key_positions);
                    let detail = diff_cells(&cells, right_cells, &layout.names, opts.ignore_case);
                    accumulate_totals(&mut report, &detail);
                    push_row(
                        &mut report,
                        DiffRow {
                            kind: DiffKind::Modified,
                            key,
                            left_row: Some(ordinal),
                            right_row: Some(*right_row),
                            values: cells,
                            cells: detail,
                        },
                    );
                }
                ordinal += 1;
            }
        }
    }

    report.rows.sort_by_key(|row| {
        let rank = match row.kind {
            DiffKind::Modified => 0,
            DiffKind::Added => 1,
            DiffKind::Removed => 2,
        };
        (
            rank,
            row.left_row.or(row.right_row).unwrap_or(0),
        )
    });
    report.numeric_totals.sort_by_key(|total| total.column);
    Ok(report)
}

fn resolve_key_positions(keys: &[String], names: &[String]) -> Result<Vec<usize>, String> {
    if keys.is_empty() {
        return Err("KEY_REQUIRED".to_string());
    }
    if keys.len() > DIFF_MAX_KEY_COLUMNS {
        return Err("KEY_TOO_MANY".to_string());
    }
    let mut out = Vec::with_capacity(keys.len());
    for name in keys {
        let pos = names
            .iter()
            .position(|n| n.trim().eq_ignore_ascii_case(name.trim()))
            .ok_or_else(|| format!("KEY_NOT_FOUND: {name}"))?;
        if !out.contains(&pos) {
            out.push(pos);
        }
    }
    Ok(out)
}

/// 明细始终按上限截断，计数不受影响；`details_truncated` 让界面如实标注。
fn push_row(report: &mut DiffReport, row: DiffRow) {
    if report.rows.len() >= DIFF_MAX_DETAILS {
        report.details_truncated = true;
        return;
    }
    report.rows.push(row);
}

fn accumulate_totals(report: &mut DiffReport, cells: &[DiffCell]) {
    for cell in cells {
        let (Some(old), Some(new)) = (
            parse_plain_number(&cell.old),
            parse_plain_number(&cell.new),
        ) else {
            continue;
        };
        match report
            .numeric_totals
            .iter_mut()
            .find(|total| total.column == cell.column)
        {
            Some(total) => {
                total.old_sum += old;
                total.new_sum += new;
                total.delta = total.new_sum - total.old_sum;
            }
            None => report.numeric_totals.push(DiffTotal {
                column: cell.column,
                name: cell.name.clone(),
                old_sum: old,
                new_sum: new,
                delta: new - old,
            }),
        }
    }
}

/// 主键推荐：采样前若干行，按唯一率排序，附带空值数供界面判断能不能当键用。
pub fn recommend_diff_keys(
    left: &Path,
    right: &Path,
    cache_dir: &Path,
    jobs: [u64; 2],
) -> Result<Vec<DiffKeySuggestion>, String> {
    let (left_header, mut left_input) = TableInput::open(left, cache_dir, jobs[0])?;
    let (right_header, _) = TableInput::open(right, cache_dir, jobs[1])?;
    let layout = DiffLayout::build(&left_header, &right_header);
    let left_cols: Vec<usize> = layout.pairs.iter().map(|&(l, _)| l).collect();
    let mut seen: Vec<HashSet<String>> = vec![HashSet::new(); layout.names.len()];
    let mut empties = vec![0u64; layout.names.len()];
    let mut rows = 0u64;
    while let Some(row) = left_input.next_row() {
        if rows >= DIFF_KEY_SAMPLE_ROWS {
            break;
        }
        let cells = project(&row, &left_cols);
        for (i, value) in cells.iter().enumerate() {
            let piece = value.trim();
            if piece.is_empty() {
                empties[i] += 1;
            } else {
                seen[i].insert(piece.to_string());
            }
        }
        rows += 1;
    }
    if rows == 0 {
        return Ok(Vec::new());
    }
    let mut out: Vec<DiffKeySuggestion> = layout
        .names
        .iter()
        .enumerate()
        .map(|(i, name)| DiffKeySuggestion {
            column: name.clone(),
            uniqueness: seen[i].len() as f64 / rows as f64,
            sampled_rows: rows,
            empty_values: empties[i],
        })
        .collect();
    out.sort_by(|a, b| {
        b.uniqueness
            .partial_cmp(&a.uniqueness)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    out.truncate(8);
    Ok(out)
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffExportResult {
    pub path: String,
    pub bytes: u64,
    pub detail_rows: usize,
}

/// Summary 页的值：计数写成真数值单元格（可在 Excel 里直接求和/筛选），文件名等保持文本。
enum SummaryValue {
    Text(String),
    Number(f64),
}

/// 审计件：摘要页 + 带增删改底色的明细页，一次写成、原子替换。
pub fn export_diff_audit(report: &DiffReport, dest: &Path) -> Result<DiffExportResult, String> {
    let mut workbook = Workbook::new();
    let text = Format::new().set_num_format("@");
    let head = Format::new().set_bold();
    let added = Format::new().set_background_color(Color::RGB(0xE4F4E8));
    let removed = Format::new().set_background_color(Color::RGB(0xFBE4E6));
    let modified = Format::new().set_background_color(Color::RGB(0xFDF6DE));

    {
        let summary = workbook
            .add_worksheet_with_constant_memory()
            .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
        summary
            .set_name("Summary")
            .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
        let lines: Vec<(&str, SummaryValue)> = vec![
            ("Left file", SummaryValue::Text(report.left_name.clone())),
            ("Right file", SummaryValue::Text(report.right_name.clone())),
            (
                "Mode",
                SummaryValue::Text(
                    match report.mode {
                        DiffMode::Keyed => "keyed (order independent)",
                        DiffMode::RowOrder => "row order",
                    }
                    .to_string(),
                ),
            ),
            (
                "Key columns",
                SummaryValue::Text(report.key_columns.join(" + ")),
            ),
            (
                "Compared columns",
                SummaryValue::Number(report.columns.len() as f64),
            ),
            ("Left rows", SummaryValue::Number(report.left_rows as f64)),
            ("Right rows", SummaryValue::Number(report.right_rows as f64)),
            ("Added", SummaryValue::Number(report.added as f64)),
            ("Removed", SummaryValue::Number(report.removed as f64)),
            ("Modified", SummaryValue::Number(report.modified as f64)),
            ("Unchanged", SummaryValue::Number(report.unchanged as f64)),
            (
                "Duplicate keys (left)",
                SummaryValue::Number(report.duplicate_keys_left as f64),
            ),
            (
                "Duplicate keys (right)",
                SummaryValue::Number(report.duplicate_keys_right as f64),
            ),
            (
                "Columns only in left",
                SummaryValue::Text(report.columns_only_left.join(", ")),
            ),
            (
                "Columns only in right",
                SummaryValue::Text(report.columns_only_right.join(", ")),
            ),
        ];
        for (i, (label, value)) in lines.iter().enumerate() {
            let row = i as u32;
            summary
                .write_string_with_format(row, 0, *label, &head)
                .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
            match value {
                SummaryValue::Text(text) => summary
                    .write_string(row, 1, text.as_str())
                    .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?,
                SummaryValue::Number(number) => summary
                    .write_number(row, 1, *number)
                    .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?,
            };
        }
        if report.details_truncated {
            let row = lines.len() as u32 + 1;
            summary
                .write_string_with_format(row, 0, "Notice", &head)
                .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
            summary
                .write_string(
                    row,
                    1,
                    format!(
                        "Counts are exact. Detail rows are capped at {DIFF_MAX_DETAILS}; \
                         the remaining changes are not listed below."
                    )
                    .as_str(),
                )
                .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
        }
        if !report.numeric_totals.is_empty() {
            let start = lines.len() as u32 + 3;
            summary
                .write_string_with_format(start, 0, "Numeric columns changed", &head)
                .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
            for (offset, total) in report.numeric_totals.iter().enumerate() {
                let row = start + offset as u32 + 1;
                summary
                    .write_string_with_format(row, 0, total.name.as_str(), &text)
                    .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                summary
                    .write_number(row, 1, total.old_sum)
                    .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                summary
                    .write_number(row, 2, total.new_sum)
                    .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                summary
                    .write_number(row, 3, total.delta)
                    .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
            }
        }
        summary
            .set_column_width(0, 24)
            .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
        summary
            .set_column_width(1, 40)
            .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
    }

    {
        let sheet = workbook
            .add_worksheet_with_constant_memory()
            .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
        sheet
            .set_name("Changes")
            .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
        let mut header = vec![
            "status".to_string(),
            "key".to_string(),
            "left_row".to_string(),
            "right_row".to_string(),
        ];
        header.extend(report.columns.iter().cloned());
        header.push("changes".to_string());
        for (col, name) in header.iter().enumerate() {
            sheet
                .write_string_with_format(0, col as u16, name.as_str(), &head)
                .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
        }
        for (i, row) in report.rows.iter().enumerate() {
            let sheet_row = i as u32 + 1;
            let fill = match row.kind {
                DiffKind::Added => &added,
                DiffKind::Removed => &removed,
                DiffKind::Modified => &modified,
            };
            let status = match row.kind {
                DiffKind::Added => "added",
                DiffKind::Removed => "removed",
                DiffKind::Modified => "modified",
            };
            sheet
                .write_string_with_format(sheet_row, 0, status, fill)
                .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
            sheet
                .write_string_with_format(sheet_row, 1, row.key.replace('\u{1f}', " + ").as_str(), &text)
                .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
            for (offset, value) in [row.left_row, row.right_row].iter().enumerate() {
                match value {
                    Some(n) => sheet
                        .write_number(sheet_row, (2 + offset) as u16, *n as f64 + 1.0)
                        .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?,
                    None => continue,
                };
            }
            for (offset, value) in row.values.iter().enumerate() {
                let col = (4 + offset) as u16;
                let changed = row.cells.iter().any(|cell| cell.column == offset);
                let format = if changed { fill } else { &text };
                if needs_formula_guard(value) {
                    sheet
                        .write_string_with_format(
                            sheet_row,
                            col,
                            format!("'{value}").as_str(),
                            format,
                        )
                        .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                } else {
                    sheet
                        .write_string_with_format(sheet_row, col, value.as_str(), format)
                        .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
                }
            }
            if !row.cells.is_empty() {
                let detail = describe_cells(&row.cells);
                sheet
                    .write_string_with_format(
                        sheet_row,
                        (4 + report.columns.len()) as u16,
                        detail.as_str(),
                        &text,
                    )
                    .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
            }
        }
    }

    let tmp = dest.with_extension("xlsx.tmp");
    workbook
        .save(&tmp)
        .map_err(|e| format!("XLSX_WRITE_ERROR: {e}"))?;
    fs::rename(&tmp, dest).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("IO_ERROR: {e}")
    })?;
    let bytes = fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
    Ok(DiffExportResult {
        path: dest.to_string_lossy().into_owned(),
        bytes,
        detail_rows: report.rows.len(),
    })
}

fn describe_cells(cells: &[DiffCell]) -> String {
    let mut parts: Vec<String> = Vec::with_capacity(cells.len());
    for cell in cells {
        let mut text = format!("{}: {} → {}", cell.name, cell.old, cell.new);
        if let (Some(delta), pct) = (cell.delta, cell.pct_change) {
            match pct {
                Some(p) => text.push_str(&format!(" (Δ {delta:+.2}, {p:+.1}%)")),
                None => text.push_str(&format!(" (Δ {delta:+.2})")),
            }
        }
        parts.push(text);
    }
    parts.join(" | ")
}

// ── 单元测试 ────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("rocktier-table-engine-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_quoted_fields_escaped_quotes_and_crlf() {
        let data = b"name,note\r\n\"Nguyen, An\",\"said \"\"hi\"\"\"\r\nplain,\"multi\nline\"\nlast,row";
        let (r0, o0) = parse_record(data, 0, b',').unwrap();
        assert_eq!(r0, vec!["name", "note"]);
        let (r1, o1) = parse_record(data, o0, b',').unwrap();
        assert_eq!(r1, vec!["Nguyen, An", "said \"hi\""]);
        let (r2, o2) = parse_record(data, o1, b',').unwrap();
        assert_eq!(r2, vec!["plain", "multi\nline"]);
        let (r3, o3) = parse_record(data, o2, b',').unwrap();
        assert_eq!(r3, vec!["last", "row"]);
        assert_eq!(o3, data.len());
        assert!(parse_record(data, o3, b',').is_none());
    }

    #[test]
    fn parses_empty_fields_and_trailing_delimiter() {
        let (fields, next) = parse_record(b"a,,c,\n", 0, b',').unwrap();
        assert_eq!(fields, vec!["a", "", "c", ""]);
        assert_eq!(next, 6);
    }

    #[test]
    fn scan_record_matches_parse_record_shapes() {
        let data = b"\r\n\"\",x\n\"a\"\"b\",\"multi\nline\",\"\"\r\n\"unclosed,quote\nlast,,tail";
        let mut offset = 0usize;
        while offset < data.len() {
            let (fields, next) = parse_record(data, offset, b',').unwrap();
            let (count, scan_next, blank) = scan_record(data, offset, b',').unwrap();
            assert_eq!(count, fields.len(), "field count at {offset}");
            assert_eq!(scan_next, next, "next offset at {offset}");
            assert_eq!(blank, is_blank_record(&fields), "blank flag at {offset}");
            assert!(next > offset);
            offset = next;
        }
        assert!(scan_record(data, data.len(), b',').is_none());
    }

    #[test]
    fn sniffs_delimiters() {
        let csv = b"a,b,c\n1,2,3\n4,5,6\n";
        assert_eq!(sniff_delimiter(csv, None), b',');
        let tsv = b"a\tb\tc\n1\t2\t3\n";
        assert_eq!(sniff_delimiter(tsv, None), b'\t');
        let semi = b"a;b;c\n1;2;3\n";
        assert_eq!(sniff_delimiter(semi, None), b';');
        let pipe = b"a|b|c\n1|2|3\n";
        assert_eq!(sniff_delimiter(pipe, None), b'|');
        let single = b"onlyone\n1\n2\n";
        assert_eq!(sniff_delimiter(single, Some(b'\t')), b'\t');
    }

    #[test]
    fn seed_caps_at_limit_and_flags_more_rows() {
        let mut data = String::from("id,name\n");
        for i in 0..250 {
            data.push_str(&format!("{i},row{i}\n"));
        }
        let seed = build_seed(data.as_bytes(), b',', Some(100)).unwrap();
        assert_eq!(seed.total_rows, 100);
        assert!(seed.capped);
        assert!(!seed.complete);
        assert_eq!(seed.columns, 2);
        assert_eq!(seed.header, vec!["id", "name"]);
        assert_eq!(seed.head_rows.len(), 100);
        assert_eq!(seed.anchors.first().unwrap().row, 0);
    }

    #[test]
    fn large_file_seed_stops_after_head_rows() {
        let mut data = String::from("id,name\n");
        for i in 0..25_000 {
            data.push_str(&format!("{i},row{i}\n"));
        }
        let seed = build_seed(data.as_bytes(), b',', Some(FREE_ROW_LIMIT)).unwrap();
        assert_eq!(seed.total_rows, HEAD_ROWS as u64);
        assert!(!seed.capped);
        assert!(!seed.complete);
    }

    #[test]
    fn seed_with_small_file_is_complete_and_not_capped() {
        let data = b"a,b\n1,2\n3,4\n";
        let seed = build_seed(data, b',', Some(FREE_ROW_LIMIT)).unwrap();
        assert_eq!(seed.total_rows, 2);
        assert!(seed.complete);
        assert!(!seed.capped);
    }

    #[test]
    fn seed_counts_irregular_rows_and_wide_rows() {
        let data = b"a,b,c\n1,2,3\n4,5\n6,7,8,9\n";
        let seed = build_seed(data, b',', None).unwrap();
        assert_eq!(seed.total_rows, 3);
        assert_eq!(seed.warnings, 2);
        assert_eq!(seed.columns, 4);
        let index = IndexState {
            header: seed.header.clone(),
            anchors: seed.anchors.clone(),
            total_rows: seed.total_rows,
            columns: seed.columns,
            warnings: seed.warnings,
            complete: seed.complete,
            capped: seed.capped,
            data_offset: seed.data_offset,
        };
        let rows = get_rows(data, &index, b',', 0, 10);
        assert_eq!(rows[1], vec!["4", "5", "", ""]);
        assert_eq!(rows[2], vec!["6", "7", "8", "9"]);
    }

    #[test]
    fn background_scan_builds_anchors_and_reads_across_them() {
        let mut data = String::from("id,value\n");
        for i in 0..3500 {
            data.push_str(&format!("{i},v{i}\n"));
        }
        let bytes = data.as_bytes();
        let mut seed = build_seed(bytes, b',', None).unwrap();
        assert!(!seed.complete);
        let mut anchors = seed.anchors.clone();
        let mut offset = seed.resume_offset;
        let mut row = seed.resume_row;
        let mut columns = seed.columns;
        let mut warnings = seed.warnings;
        let mut complete = false;
        while !complete {
            let (chunk, new_anchors) = scan_chunk(
                bytes,
                b',',
                seed.header.len(),
                None,
                offset,
                row,
                columns,
                warnings,
                64 * 1024,
            );
            anchors.extend(new_anchors);
            offset = chunk.next_offset;
            row = chunk.total_rows;
            columns = chunk.columns;
            warnings = chunk.warnings;
            complete = chunk.complete;
        }
        seed.total_rows = row;
        let index = IndexState {
            header: seed.header.clone(),
            anchors,
            total_rows: row,
            columns,
            warnings,
            complete,
            capped: false,
            data_offset: seed.data_offset,
        };
        assert_eq!(row, 3500);
        assert!(index.anchors.iter().any(|a| a.row == 1000));
        assert!(index.anchors.iter().any(|a| a.row == 3000));
        let rows = get_rows(bytes, &index, b',', 995, 10);
        assert_eq!(rows.len(), 10);
        assert_eq!(rows[0][0], "995");
        assert_eq!(rows[9][0], "1004");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn streaming_scan_matches_slice_scan_across_buffer_boundaries() {
        let dir = temp_dir("stream-scan");
        let path = dir.join("scan.csv");
        let mut data = String::from("id,note\n");
        for i in 0..65_000 {
            if i % 5_000 == 0 {
                data.push('\n');
            }
            data.push_str(&format!(
                "{i},\"line {i}\nquoted, \"\"q\"\" {}\"\r\n",
                "x".repeat(42)
            ));
        }
        fs::write(&path, &data).unwrap();
        let bytes = data.as_bytes();
        let (_, start_offset) = parse_record(bytes, 0, b',').unwrap();
        let header_len = 2;

        let mut s_off = start_offset;
        let mut s_row = 0u64;
        let mut s_cols = header_len;
        let mut s_warn = 0u64;
        let mut s_anchors: Vec<Anchor> = Vec::new();
        loop {
            let (chunk, anchors) = scan_chunk_streaming(
                &path,
                0,
                b',',
                header_len,
                None,
                s_off,
                s_row,
                s_cols,
                s_warn,
                SCAN_CHUNK_BYTES,
            )
            .unwrap();
            s_anchors.extend(anchors);
            s_off = chunk.next_offset;
            s_row = chunk.total_rows;
            s_cols = chunk.columns;
            s_warn = chunk.warnings;
            if chunk.complete || chunk.capped {
                assert!(chunk.complete && !chunk.capped);
                break;
            }
        }

        let mut f_off = start_offset;
        let mut f_row = 0u64;
        let mut f_cols = header_len;
        let mut f_warn = 0u64;
        let mut f_anchors: Vec<Anchor> = Vec::new();
        loop {
            let (chunk, anchors) = scan_chunk(
                bytes,
                b',',
                header_len,
                None,
                f_off,
                f_row,
                f_cols,
                f_warn,
                SCAN_CHUNK_BYTES,
            );
            f_anchors.extend(anchors);
            f_off = chunk.next_offset;
            f_row = chunk.total_rows;
            f_cols = chunk.columns;
            f_warn = chunk.warnings;
            if chunk.complete || chunk.capped {
                break;
            }
        }
        assert_eq!(s_row, 65_000);
        assert_eq!(s_row, f_row);
        assert_eq!(s_cols, f_cols);
        assert_eq!(s_warn, f_warn);
        assert_eq!(s_anchors, f_anchors);
        assert_eq!(s_off, bytes.len());

        let (capped_chunk, capped_anchors) = scan_chunk_streaming(
            &path,
            0,
            b',',
            header_len,
            Some(12_000),
            start_offset,
            0,
            header_len,
            0,
            SCAN_CHUNK_BYTES,
        )
        .unwrap();
        let (slice_chunk, slice_anchors) = scan_chunk(
            bytes,
            b',',
            header_len,
            Some(12_000),
            start_offset,
            0,
            header_len,
            0,
            SCAN_CHUNK_BYTES,
        );
        assert_eq!(capped_chunk.capped, slice_chunk.capped);
        assert_eq!(capped_chunk.complete, slice_chunk.complete);
        assert_eq!(capped_chunk.total_rows, slice_chunk.total_rows);
        assert_eq!(capped_anchors, slice_anchors);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_finds_matches_and_can_be_cancelled() {
        let data = b"name,city\nAlice,Berlin\nBob,Paris\nalice,London\n";
        let seed = build_seed(data, b',', None).unwrap();
        let index = IndexState {
            header: seed.header.clone(),
            anchors: seed.anchors.clone(),
            total_rows: seed.total_rows,
            columns: seed.columns,
            warnings: seed.warnings,
            complete: seed.complete,
            capped: seed.capped,
            data_offset: seed.data_offset,
        };
        let out = find_cells(data, &index, b',', "alice", 0, false, 10, &|| false);
        assert_eq!(out.hits.len(), 2);
        assert_eq!(out.hits[0].row, 0);
        assert_eq!(out.hits[1].row, 2);
        let out = find_cells(data, &index, b',', "Alice", 0, true, 10, &|| false);
        assert_eq!(out.hits.len(), 1);
        let out = find_cells(data, &index, b',', "alice", 0, false, 10, &|| true);
        assert!(out.cancelled);
    }

    #[test]
    fn export_quotes_rewrites_delimiter_and_guards_formulas() {
        let dir = temp_dir("export");
        let src = b"a,b,c\n\"x,y\",\"q\"\"z\",\"=SUM(1,2)\"\nplain,text,@cmd\n";
        let dest = dir.join("out.tsv");
        let res = export_csv(src, b',', &dest, b'\t', true, None, true).unwrap();
        assert_eq!(res.rows, 2);
        let out = fs::read_to_string(&dest).unwrap();
        assert_eq!(
            out,
            "a\tb\tc\nx,y\t\"q\"\"z\"\t'=SUM(1,2)\nplain\ttext\t'@cmd\n"
        );
        // 预览限 1 行数据
        let preview = dir.join("preview.csv");
        let res = export_csv(src, b',', &preview, b',', false, Some(1), false).unwrap();
        assert_eq!(res.rows, 1);
        assert_eq!(
            fs::read_to_string(&preview).unwrap(),
            "\"x,y\",\"q\"\"z\",\"=SUM(1,2)\"\n"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn writes_utf8_source_and_transcodes_gbk_via_cache() {
        let dir = temp_dir("source");
        let utf8_path = dir.join("a.csv");
        fs::write(&utf8_path, b"h1,h2\n1,2\n").unwrap();
        let src = prepare_source(&utf8_path, None, None, &dir.join("cache"), 1).unwrap();
        assert_eq!(src.encoding, "UTF-8");
        assert_eq!(src.delimiter, b',');
        assert_eq!(src.data(), b"h1,h2\n1,2\n");
        assert!(src.temp_path.is_none());

        // GBK 的「姓名,城市」加上两条记录
        let (gbk_bytes, _, _) = encoding_rs::GBK.encode("姓名,城市\n张三,北京\n");
        let gbk_path = dir.join("gbk.csv");
        fs::write(&gbk_path, &gbk_bytes).unwrap();
        let src = prepare_source(&gbk_path, Some("gbk"), None, &dir.join("cache"), 2).unwrap();
        let text = std::str::from_utf8(src.data()).unwrap();
        assert!(text.contains("姓名"));
        assert!(src.temp_path.is_some());
        let temp = src.temp_path.clone().unwrap();
        drop(src);
        assert!(!temp.exists(), "临时转码文件必须在 Source 释放后删除");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sample_csv_has_requested_rows_and_quoted_customers() {
        let bytes = sample_csv(100_000);
        let seed = build_seed(&bytes, b',', None).unwrap();
        assert_eq!(seed.header.len(), 10);
        let mut row = 0u64;
        let mut offset = seed.data_offset;
        while offset < bytes.len() {
            let (fields, next) = parse_record(&bytes, offset, b',').unwrap();
            assert_eq!(fields.len(), 10, "row {row} must have 10 columns");
            assert!(!fields[8].is_empty());
            offset = next;
            row += 1;
        }
        assert_eq!(row, SAMPLE_ROWS);
        // 客户名含逗号，必须被引号包住出现在原始字节里。
        assert!(bytes.windows(9).any(|w| w == b",\"Nguyen,"));
    }

    #[test]
    fn rejects_empty_source() {
        let dir = temp_dir("empty");
        let p = dir.join("empty.csv");
        fs::write(&p, b"").unwrap();
        assert_eq!(prepare_source(&p, None, None, &dir, 1).err().as_deref(), Some("EMPTY_FILE"));
        let _ = fs::remove_dir_all(&dir);
    }

    fn read_sheet(path: &Path) -> calamine::Range<Data> {
        let mut workbook = calamine::open_workbook_auto(path).unwrap();
        workbook.worksheet_range_at(0).unwrap().unwrap()
    }

    /// 判据本身已上收 `crates/sheet-rescue/src/protect.rs`，断言跟着搬过去；
    /// 这里只留 Table 自己的「按判据选出的存储形态能不能解析回数值」这一层。
    #[test]
    fn plain_number_parser_accepts_only_safe_literals() {
        assert_eq!(parse_plain_number("1234.50"), Some(1234.5));
        assert_eq!(parse_plain_number("001234"), None);
        assert_eq!(parse_plain_number("1234567890123456"), None);
        assert_eq!(parse_plain_number("0.5"), Some(0.5));
        assert_eq!(parse_plain_number("1E5"), None);
    }

    #[test]
    fn xlsx_export_protects_text_and_keeps_numbers_numeric() {
        let dir = temp_dir("xlsx-protect");
        let src = concat!(
            "postcode,id_card,order_no,amount,joined,note,mixed\n",
            "001234,110105194912310021,12345678901234567890,1234.50,2025-01-02,hello,1E5\n",
            "00123,110105194912310022,12345678901234567891,89.99,2025-02-03,world,0012-03\n",
        )
        .as_bytes();
        let plan = plan_xlsx(src, b',', &[], 1_000).unwrap();
        assert_eq!(plan.protected_columns, vec![0, 1, 2, 4, 6]);
        assert_eq!(plan.columns[0].kind, "text");
        assert_eq!(plan.columns[3].kind, "number");
        assert!(plan.columns[2].precision_risk);
        assert!(!plan.columns[0].precision_risk);

        let dest = dir.join("out.xlsx");
        let res = export_xlsx(src, b',', &dest, true, None, &[], None).unwrap();
        assert_eq!(res.rows, 2);
        assert_eq!(res.files, vec![dest.to_string_lossy().into_owned()]);
        let range = read_sheet(&dest);
        let cell = |row: usize, col: usize| range.get((row, col)).cloned().unwrap_or(Data::Empty);
        assert_eq!(cell(0, 0), Data::String("postcode".to_string()));
        assert_eq!(cell(1, 0), Data::String("001234".to_string()));
        assert_eq!(cell(1, 1), Data::String("110105194912310021".to_string()));
        assert_eq!(cell(1, 2), Data::String("12345678901234567890".to_string()));
        assert!(numbers_close(data_as_number(&cell(1, 3)).unwrap(), 1234.5));
        assert_eq!(cell(1, 4), Data::String("2025-01-02".to_string()));
        assert_eq!(cell(1, 5), Data::String("hello".to_string()));
        assert_eq!(cell(1, 6), Data::String("1E5".to_string()));
        assert!(numbers_close(data_as_number(&cell(2, 3)).unwrap(), 89.99));
        assert_eq!(cell(2, 6), Data::String("0012-03".to_string()));
        assert!(res.bytes > 0);

        let overrides = vec![
            ColumnOverride { column: 0, kind: ColumnType::Number },
            ColumnOverride { column: 3, kind: ColumnType::Text },
            ColumnOverride { column: 4, kind: ColumnType::Date },
        ];
        let plan = plan_xlsx(src, b',', &overrides, 1_000).unwrap();
        assert_eq!(plan.protected_columns, vec![1, 2, 3, 6]);
        assert_eq!(plan.columns[0].kind, "number");
        assert_eq!(plan.columns[3].kind, "text");
        assert_eq!(plan.columns[4].kind, "date");
        let over_dest = dir.join("override.xlsx");
        let res = export_xlsx(src, b',', &over_dest, true, None, &overrides, None).unwrap();
        assert_eq!(res.rows, 2);
        let range = read_sheet(&over_dest);
        let cell = |row: usize, col: usize| range.get((row, col)).cloned().unwrap_or(Data::Empty);
        assert!(numbers_close(data_as_number(&cell(1, 0)).unwrap(), 1234.0));
        assert_eq!(cell(1, 3), Data::String("1234.50".to_string()));
        assert!(!matches!(cell(1, 4), Data::String(_)));
        assert!(numbers_close(data_as_number(&cell(2, 0)).unwrap(), 123.0));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn xlsx_column_override_precision_warning_is_reported() {
        let src = b"code,name\n110105194912310021,Alice\n";
        let plan = plan_xlsx(src, b',', &[], 100).unwrap();
        assert!(plan.columns[0].precision_risk);
        assert_eq!(plan.columns[0].kind, "text");
        let overrides = vec![ColumnOverride { column: 0, kind: ColumnType::Number }];
        let plan = plan_xlsx(src, b',', &overrides, 100).unwrap();
        assert!(plan.columns[0].precision_risk);
        assert_eq!(plan.columns[0].kind, "number");
        assert!(!plan.columns[0].protected);
    }

    #[test]
    fn xlsx_export_survives_dirty_csv() {
        let dir = temp_dir("xlsx-dirty");
        let src = concat!(
            "id,note,extra\r\n",
            "1,\"line1\nline2\",a\n",
            "2,\"said \"\"hi\"\"\",\r",
            "3,short\r\n",
            "4,\"unclosed",
        )
        .as_bytes();
        let dest = dir.join("dirty.xlsx");
        let res = export_xlsx(src, b',', &dest, true, None, &[], None).unwrap();
        assert_eq!(res.rows, 4);
        let range = read_sheet(&dest);
        let cell = |row: usize, col: usize| range.get((row, col)).cloned().unwrap_or(Data::Empty);
        assert_eq!(cell(1, 1), Data::String("line1\nline2".to_string()));
        assert_eq!(cell(2, 1), Data::String("said \"hi\"".to_string()));
        assert_eq!(cell(3, 1), Data::String("short".to_string()));
        assert_eq!(cell(4, 1), Data::String("unclosed".to_string()));
        assert_eq!(cell(3, 2), Data::Empty);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn utf16le_bom_source_transcodes_cjk_emoji_to_utf8() {
        let dir = temp_dir("utf16");
        let mut raw = vec![0xFFu8, 0xFE];
        for unit in "姓名,备注\r\n张三,😀 東京\r\n".encode_utf16() {
            raw.extend_from_slice(&unit.to_le_bytes());
        }
        let path = dir.join("bom.csv");
        fs::write(&path, &raw).unwrap();
        let src = prepare_source(&path, None, None, &dir.join("cache"), 9).unwrap();
        let text = std::str::from_utf8(src.data()).unwrap();
        assert!(text.starts_with("姓名,备注"));
        assert!(text.contains("😀 東京"));
        assert!(!text.contains('\u{feff}'));
        assert!(src.encoding.starts_with("UTF-16"));
        assert!(src.temp_path.is_some());
        let temp = src.temp_path.clone().unwrap();
        drop(src);
        assert!(!temp.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn xlsx_export_streams_rows_and_respects_limit_and_header_toggle() {
        let dir = temp_dir("xlsx-stream");
        let bytes = sample_csv(2_000);
        let dest = dir.join("sample.xlsx");
        let res = export_xlsx(&bytes, b',', &dest, true, None, &[], None).unwrap();
        assert_eq!(res.rows, 2_000);
        let range = read_sheet(&dest);
        assert_eq!(range.get((0, 0)).cloned(), Some(Data::String("Order ID".to_string())));

        let limited = dir.join("limited.xlsx");
        let res = export_xlsx(&bytes, b',', &limited, false, Some(100), &[], None).unwrap();
        assert_eq!(res.rows, 100);
        let range = read_sheet(&limited);
        assert_eq!(range.get_size().0, 100);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn xlsx_volume_naming_splits_over_excel_row_limit() {
        assert_eq!(XLSX_MAX_DATA_ROWS, 1_048_575);
        assert_eq!(1_048_575u64.div_ceil(XLSX_MAX_DATA_ROWS), 1);
        assert_eq!(1_048_576u64.div_ceil(XLSX_MAX_DATA_ROWS), 2);
        let dir = temp_dir("xlsx-volumes");
        let dest = dir.join("orders.xlsx");
        assert_eq!(volume_paths(&dest, 1), vec![dest.clone()]);
        assert_eq!(
            volume_paths(&dest, 3),
            vec![
                dir.join("orders-part1.xlsx"),
                dir.join("orders-part2.xlsx"),
                dir.join("orders-part3.xlsx"),
            ]
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn xlsx_handles_header_only_wide_sheets_and_oversized_cells() {
        let dir = temp_dir("xlsx-edge");
        let dest = dir.join("header.xlsx");
        let res = export_xlsx(b"id,name\n", b',', &dest, true, None, &[], None).unwrap();
        assert_eq!(res.rows, 0);
        let range = read_sheet(&dest);
        assert_eq!(range.get((0, 0)).cloned(), Some(Data::String("id".to_string())));
        assert_eq!(range.get((0, 1)).cloned(), Some(Data::String("name".to_string())));

        let mut wide = String::new();
        for col in 0..1_050 {
            if col > 0 {
                wide.push(',');
            }
            wide.push_str(&format!("c{col}"));
        }
        wide.push('\n');
        for col in 0..1_050 {
            if col > 0 {
                wide.push(',');
            }
            wide.push_str(&format!("{col}"));
        }
        wide.push('\n');
        let wide_dest = dir.join("wide.xlsx");
        let res = export_xlsx(wide.as_bytes(), b',', &wide_dest, true, None, &[], None).unwrap();
        assert_eq!(res.rows, 1);
        let range = read_sheet(&wide_dest);
        assert_eq!(range.get_size().1, 1_050);

        let mut too_wide = String::new();
        for col in 0..16_385 {
            if col > 0 {
                too_wide.push(',');
            }
            too_wide.push_str(&format!("c{col}"));
        }
        too_wide.push('\n');
        let too_wide_dest = dir.join("too-wide.xlsx");
        let err = export_xlsx(too_wide.as_bytes(), b',', &too_wide_dest, true, None, &[], None).unwrap_err();
        assert_eq!(err, "TOO_MANY_COLUMNS");
        assert!(!too_wide_dest.exists());

        let huge = format!("id,note\n1,{}\n", "x".repeat(33_000));
        let huge_dest = dir.join("huge.xlsx");
        let err = export_xlsx(huge.as_bytes(), b',', &huge_dest, true, None, &[], None).unwrap_err();
        assert!(err.starts_with("XLSX_WRITE_ERROR"));
        assert!(!huge_dest.exists());
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().contains("rocktier-tmp"))
            .collect();
        assert!(leftovers.is_empty());

        let missing_dest = dir.join("missing-subdir").join("out.xlsx");
        let err = export_xlsx(b"id\n1\n", b',', &missing_dest, true, None, &[], None).unwrap_err();
        assert!(err.starts_with("XLSX_WRITE_ERROR"));
        assert!(!missing_dest.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn profiler_reports_shape_numeric_stats_and_cancellation() {
        let data = b"name,amount,code\nAlice,10,001\nBob,20,002\n,30,003\nAlice,,004\n";
        let name = profile_column_bytes(data, b',', 0, None, &|| false, &|_| {});
        assert_eq!(name.total_rows, 4);
        assert_eq!(name.non_empty, 3);
        assert_eq!(name.empty, 1);
        assert_eq!(name.unique, 2);
        assert!(!name.numeric);
        assert_eq!(name.min, None);
        assert_eq!(name.sum, 0.0);
        assert!(!name.cancelled);
        assert!(name.complete);

        let amount = profile_column_bytes(data, b',', 1, None, &|| false, &|_| {});
        assert_eq!(amount.total_rows, 4);
        assert_eq!(amount.non_empty, 3);
        assert_eq!(amount.empty, 1);
        assert_eq!(amount.unique, 3);
        assert!(amount.numeric);
        assert_eq!(amount.numeric_count, 3);
        assert_eq!(amount.min, Some(10.0));
        assert_eq!(amount.max, Some(30.0));
        assert_eq!(amount.sum, 60.0);
        assert_eq!(amount.avg, 20.0);

        // 前导零编号按文本处理，不误报成数值列。
        let code = profile_column_bytes(data, b',', 2, None, &|| false, &|_| {});
        assert_eq!(code.unique, 4);
        assert!(!code.numeric);

        let limited = profile_column_bytes(data, b',', 1, Some(2), &|| false, &|_| {});
        assert_eq!(limited.total_rows, 2);
        assert_eq!(limited.sum, 30.0);
        assert!(!limited.complete);

        let cancelled = profile_column_bytes(data, b',', 1, None, &|| true, &|_| {});
        assert!(cancelled.cancelled);
        assert!(!cancelled.complete);
        assert_eq!(cancelled.total_rows, 0);
    }

    #[test]
    fn clean_export_filters_by_column_and_dedupes_to_csv_and_xlsx() {
        let source = b"name,status,amount,code\nAlice,Paid,10,1234567890123456\nBob,paid,20,1234567890123457\nCara,Unpaid,30,1234567890123458\nAlice,Paid,40,1234567890123459\n";
        let filter = ColumnFilter {
            column: 1,
            op: FilterOp::Equals,
            value: "PAID".to_string(),
        };
        assert!(row_matches_filter(
            &[
                "Alice".to_string(),
                "Paid".to_string(),
                "10".to_string(),
                "1234567890123456".to_string(),
            ],
            &filter
        ));
        assert!(!row_matches_filter(
            &[
                "Cara".to_string(),
                "Unpaid".to_string(),
                "30".to_string(),
                "1234567890123458".to_string(),
            ],
            &filter
        ));
        let non_empty = ColumnFilter {
            column: 0,
            op: FilterOp::NonEmpty,
            value: String::new(),
        };
        assert!(row_matches_filter(&["Alice".to_string()], &non_empty));
        assert!(!row_matches_filter(&["".to_string()], &non_empty));
        let contains = ColumnFilter {
            column: 0,
            op: FilterOp::Contains,
            value: "ali".to_string(),
        };
        assert!(row_matches_filter(&["Alice".to_string()], &contains));

        let dir = temp_dir("clean-export");
        let csv_dest = dir.join("cleaned.csv");
        let res = export_clean_csv(
            source,
            b',',
            &csv_dest,
            b',',
            true,
            None,
            false,
            Some(&filter),
            Some(0),
        )
        .unwrap();
        assert_eq!(res.rows, 2);
        assert_eq!(
            fs::read_to_string(&csv_dest).unwrap(),
            "name,status,amount,code\nAlice,Paid,10,1234567890123456\nBob,paid,20,1234567890123457\n"
        );

        let preview_dest = dir.join("preview.csv");
        let res = export_clean_csv(
            source,
            b',',
            &preview_dest,
            b'\t',
            false,
            Some(1),
            false,
            Some(&filter),
            Some(0),
        )
        .unwrap();
        assert_eq!(res.rows, 1);
        assert_eq!(
            fs::read_to_string(&preview_dest).unwrap(),
            "Alice\tPaid\t10\t1234567890123456\n"
        );

        let xlsx_dest = dir.join("cleaned.xlsx");
        let res = export_xlsx_clean(
            source,
            b',',
            &xlsx_dest,
            true,
            None,
            &[],
            Some(&filter),
            Some(0),
        )
        .unwrap();
        assert_eq!(res.rows, 2);
        let range = read_sheet(&xlsx_dest);
        let cell = |row: usize, col: usize| range.get((row, col)).cloned().unwrap_or(Data::Empty);
        assert_eq!(cell(0, 0), Data::String("name".to_string()));
        assert_eq!(cell(1, 0), Data::String("Alice".to_string()));
        assert_eq!(cell(2, 0), Data::String("Bob".to_string()));
        assert_eq!(cell(1, 1), Data::String("Paid".to_string()));
        assert!(numbers_close(data_as_number(&cell(1, 2)).unwrap(), 10.0));
        assert_eq!(cell(1, 3), Data::String("1234567890123456".to_string()));
        assert_eq!(cell(2, 3), Data::String("1234567890123457".to_string()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn desktop_rescue_repairs_long_digits_locally() {
        let dir = temp_dir("rescue-sheet");
        let src = dir.join("risky.xlsx");
        let mut workbook = Workbook::new();
        let worksheet = workbook.add_worksheet();
        worksheet.write_string(0, 0, "Order ID").unwrap();
        worksheet
            .write_number(1, 0, 1_234_567_890_123_456.0)
            .unwrap();
        let bytes = workbook.save_to_buffer().unwrap();
        fs::write(&src, &bytes).unwrap();
        let dest = dir.join("repaired.xlsx");
        let res = rescue_sheet(&src, &dest).unwrap();
        assert_eq!(res.sheets, 1);
        assert_eq!(res.locked, 1);
        assert_eq!(res.images, 0);
        assert!(!res.converted);
        assert_eq!(res.path, dest.to_string_lossy().into_owned());
        assert_eq!(res.reasons.len(), 1);
        assert_eq!(res.reasons[0].reason, "LONG_DIGITS");
        assert_eq!(res.reasons[0].count, 1);
        assert_eq!(res.changes[0].cell, "A2");
        assert_eq!(res.changes[0].value, "1234567890123456");
        assert_eq!(fs::read(&src).unwrap(), bytes, "源文件必须保持不变");
        let range = read_sheet(&dest);
        assert_eq!(
            range.get((1, 0)).cloned(),
            Some(Data::String("1234567890123456".to_string()))
        );

        let bad = dir.join("not-excel.xlsx");
        fs::write(&bad, b"just text").unwrap();
        let err = rescue_sheet(&bad, &dir.join("bad-out.xlsx")).unwrap_err();
        assert_eq!(err, "NOT_XLSX");
        let _ = fs::remove_dir_all(&dir);
    }

    fn index_from_seed(seed: &Seed) -> IndexState {
        IndexState {
            header: seed.header.clone(),
            anchors: seed.anchors.clone(),
            total_rows: seed.total_rows,
            columns: seed.columns,
            warnings: seed.warnings,
            complete: seed.complete,
            capped: seed.capped,
            data_offset: seed.data_offset,
        }
    }

    fn rule(column: usize, op: FilterOp, value: &str) -> ColumnFilter {
        ColumnFilter {
            column,
            op,
            value: value.to_string(),
        }
    }

    #[test]
    fn filter_operators_cover_extended_set_and_and_or_logic() {
        let row: Vec<String> = ["Alice", "Paid", "10", "2025-01-02"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert!(row_matches_filter(&row, &rule(0, FilterOp::NotContains, "zz")));
        assert!(!row_matches_filter(&row, &rule(0, FilterOp::NotContains, "LIC")));
        assert!(row_matches_filter(&row, &rule(1, FilterOp::NotEquals, "Unpaid")));
        assert!(row_matches_filter(&row, &rule(0, FilterOp::StartsWith, "ali")));
        assert!(!row_matches_filter(&row, &rule(0, FilterOp::Empty, "")));
        assert!(row_matches_filter(&row, &rule(0, FilterOp::NonEmpty, "")));
        assert!(row_matches_filter(&row, &rule(2, FilterOp::Gt, "9")));
        assert!(row_matches_filter(&row, &rule(2, FilterOp::Gte, "10")));
        assert!(row_matches_filter(&row, &rule(2, FilterOp::Lt, "11")));
        assert!(row_matches_filter(&row, &rule(2, FilterOp::Lte, "10")));
        // 数值自动比较：9 不大于 10（不能按字典序比较）。
        let row9: Vec<String> = ["a", "b", "9", ""].iter().map(|s| s.to_string()).collect();
        assert!(!row_matches_filter(&row9, &rule(2, FilterOp::Gt, "10")));
        // 非数值回退字典序比较。
        assert!(row_matches_filter(&row, &rule(3, FilterOp::Gt, "2024")));
        let and_filters = vec![
            rule(0, FilterOp::StartsWith, "ali"),
            rule(1, FilterOp::Equals, "paid"),
        ];
        assert!(row_matches_filters(&row, &and_filters, FilterLogic::And));
        let or_filters = vec![
            rule(0, FilterOp::Equals, "bob"),
            rule(1, FilterOp::Equals, "paid"),
        ];
        assert!(row_matches_filters(&row, &or_filters, FilterLogic::Or));
        let or_none = vec![
            rule(0, FilterOp::Equals, "bob"),
            rule(1, FilterOp::Equals, "unpaid"),
        ];
        assert!(!row_matches_filters(&row, &or_none, FilterLogic::Or));
        assert!(row_matches_filters(&row, &[], FilterLogic::And));
    }

    #[test]
    fn view_transform_filters_sorts_columns_and_maps_rows() {
        let data = b"name,amount,group\nAlice,10,B\nBob,2,A\nCara,30,B\nDan,,A\n";
        let seed = build_seed(data, b',', None).unwrap();
        let index = index_from_seed(&seed);

        let filtered = ViewTransform {
            filters: vec![rule(2, FilterOp::Equals, "b")],
            logic: FilterLogic::And,
            ..Default::default()
        };
        let outcome = build_view(data, &index, b',', &filtered, &|| false).unwrap();
        assert!(!outcome.cancelled);
        assert_eq!(outcome.matched, 2);
        assert_eq!(outcome.row_ids, vec![0, 2]);
        let rows = get_rows_view(data, &index, b',', Some(&outcome.row_ids), 0, 10);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0][0], "Alice");
        assert_eq!(rows[1][0], "Cara");

        let sorted = ViewTransform {
            sort: Some(SortSpec {
                col: 1,
                dir: SortDir::Asc,
                numeric_auto: true,
            }),
            ..Default::default()
        };
        let outcome = build_view(data, &index, b',', &sorted, &|| false).unwrap();
        assert_eq!(outcome.row_ids, vec![1, 0, 2, 3], "数值升序且空值置后");
        let desc = ViewTransform {
            sort: Some(SortSpec {
                col: 1,
                dir: SortDir::Desc,
                numeric_auto: true,
            }),
            ..Default::default()
        };
        let outcome = build_view(data, &index, b',', &desc, &|| false).unwrap();
        assert_eq!(outcome.row_ids, vec![2, 0, 1, 3], "数值降序且空值仍置后");

        let combined = ViewTransform {
            sort: Some(SortSpec {
                col: 1,
                dir: SortDir::Desc,
                numeric_auto: true,
            }),
            filters: vec![rule(2, FilterOp::Equals, "a")],
            logic: FilterLogic::Or,
            hidden_cols: vec![2],
            col_order: vec![2, 0, 1],
            frozen_cols: 1,
            ..Default::default()
        };
        let outcome = build_view(data, &index, b',', &combined, &|| false).unwrap();
        assert_eq!(outcome.row_ids, vec![1, 3]);
        assert_eq!(combined.effective_columns(3), vec![0, 1]);
        let hidden_only = ViewTransform {
            hidden_cols: vec![2],
            ..Default::default()
        };
        assert_eq!(hidden_only.effective_columns(3), vec![0, 1]);

        let identity = build_view(data, &index, b',', &ViewTransform::default(), &|| false).unwrap();
        assert_eq!(identity.matched, 4);
        assert!(identity.row_ids.is_empty());
        let cancelled = build_view(data, &index, b',', &sorted, &|| true).unwrap();
        assert!(cancelled.cancelled);
    }

    #[test]
    fn view_materialization_orders_and_hides_columns() {
        let dir = temp_dir("view-materialize");
        let data = b"a,b,c\n1,x,p\n2,y,q\n";
        let seed = build_seed(data, b',', None).unwrap();
        let index = index_from_seed(&seed);
        let transform = ViewTransform {
            filters: vec![rule(0, FilterOp::Gte, "2")],
            hidden_cols: vec![1],
            col_order: vec![2, 0, 1],
            ..Default::default()
        };
        let dest = dir.join("view.csv");
        let written = materialize_view_csv_file(data, &index, b',', &transform, &dest, None, &|| false).unwrap();
        assert_eq!(written, 1);
        assert_eq!(fs::read_to_string(&dest).unwrap(), "c,a\nq,2\n");
        let limited = dir.join("limited.csv");
        let written = materialize_view_csv_file(data, &index, b',', &transform, &limited, Some(0), &|| false).unwrap();
        assert_eq!(written, 0);
        assert_eq!(fs::read_to_string(&limited).unwrap(), "c,a\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn header_row_skips_metadata_rows_and_rebuilds_seed() {
        let data = b"Monthly Report\nGenerated 2026-12-30\nname,amount\nAlice,10\nBob,20\n";
        let seed = build_seed_from_row(data, b',', 2, None).unwrap();
        assert_eq!(seed.header, vec!["name", "amount"]);
        assert_eq!(seed.total_rows, 2);
        assert_eq!(seed.head_rows[0], vec!["Alice", "10"]);
        let index = index_from_seed(&seed);
        let rows = get_rows(data, &index, b',', 1, 1);
        assert_eq!(rows[0][1], "20");
        assert_eq!(
            build_seed_from_row(data, b',', 9, None).unwrap_err(),
            "INVALID_HEADER_ROW"
        );
        let dir = temp_dir("header-row");
        let csv = dir.join("dirty.csv");
        fs::write(&csv, data).unwrap();
        let sheets = list_workbook_sheets(&csv);
        assert_eq!(sheets.unwrap_err(), "NOT_XLSX");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn workbook_sheet_conversion_lists_and_switches_sheets() {
        let dir = temp_dir("sheet-convert");
        let path = dir.join("multi.xlsx");
        let mut workbook = Workbook::new();
        {
            let ws = workbook.add_worksheet();
            ws.write_string(0, 0, "first_header").unwrap();
            ws.write_string(1, 0, "first_value").unwrap();
        }
        {
            let ws = workbook.add_worksheet();
            ws.write_string(0, 0, "id").unwrap();
            ws.write_string(0, 1, "city").unwrap();
            ws.write_string(1, 0, "001").unwrap();
            ws.write_string(1, 1, "Paris").unwrap();
        }
        workbook.save(&path).unwrap();
        let sheets = list_workbook_sheets(&path).unwrap();
        assert_eq!(sheets.len(), 2);
        let second = sheets[1].clone();
        let csv = dir.join("second.csv");
        let (all, active) = convert_sheet_to_csv(&path, Some(&second), &csv).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(active, second);
        let text = fs::read_to_string(&csv).unwrap();
        assert!(text.starts_with("id,city\n001,Paris\n"), "unexpected csv: {text}");
        assert!(convert_sheet_to_csv(&path, Some("missing"), &csv).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_tables_mixes_formats_union_header_and_precision_locks() {
        let dir = temp_dir("merge");
        let csv = dir.join("a.csv");
        fs::write(&csv, "id,name,code\n1,Alice,00123\n2,Bob,00456\n").unwrap();
        let tsv = dir.join("b.tsv");
        fs::write(&tsv, "id\tcity\n3\tParis\n4\tBerlin\n").unwrap();
        let xlsx = dir.join("c.xlsx");
        let mut workbook = Workbook::new();
        {
            let ws = workbook.add_worksheet();
            ws.write_string(0, 0, "id").unwrap();
            ws.write_string(0, 1, "name").unwrap();
            ws.write_string(1, 0, "5").unwrap();
            ws.write_string(1, 1, "Cara").unwrap();
        }
        workbook.save(&xlsx).unwrap();

        let dest = dir.join("merged.xlsx");
        let opts = MergeOptions {
            align: MergeAlign::UnionByHeader,
            include_source: true,
        };
        let res = merge_tables(
            &[csv.clone(), tsv.clone(), xlsx.clone()],
            &dest,
            &opts,
            &dir.join("cache"),
            1,
            &|| false,
        )
        .unwrap();
        assert_eq!(res.rows, 5);
        assert_eq!(res.sources, 3);
        assert!(!res.files.is_empty());
        let range = read_sheet(&dest);
        let header: Vec<String> = (0..5)
            .map(|c| match range.get((0, c)) {
                Some(Data::String(s)) => s.clone(),
                _ => String::new(),
            })
            .collect();
        assert_eq!(header, vec!["id", "name", "code", "city", "_source_file"]);
        // 精度锁文本：前导零编号必须保持为字符串。
        assert_eq!(
            range.get((1, 2)).cloned(),
            Some(Data::String("00123".to_string()))
        );
        assert_eq!(
            range.get((3, 3)).cloned(),
            Some(Data::String("Paris".to_string()))
        );
        assert_eq!(
            range.get((4, 3)).cloned(),
            Some(Data::String("Berlin".to_string()))
        );
        // by_position 输出 CSV。
        let csv_dest = dir.join("merged.csv");
        let pos_opts = MergeOptions {
            align: MergeAlign::ByPosition,
            include_source: false,
        };
        let res = merge_tables(
            &[csv.clone(), tsv.clone()],
            &csv_dest,
            &pos_opts,
            &dir.join("cache"),
            2,
            &|| false,
        )
        .unwrap();
        assert_eq!(res.rows, 4);
        let text = fs::read_to_string(&csv_dest).unwrap();
        assert!(text.starts_with("id,name,code\n1,Alice,00123\n2,Bob,00456\n3,Paris,\n4,Berlin,\n"));
        let expanded = expand_input_paths(std::slice::from_ref(&dir)).unwrap();
        assert!(expanded.contains(&csv) && expanded.contains(&tsv) && expanded.contains(&xlsx));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn split_by_column_streams_groups_safe_names_and_skips_empty() {
        let dir = temp_dir("split");
        let data = "id,region\n1,A/B\n2,A:B\n3,\n4,A/B\n5,CON\n".as_bytes();
        let seed = build_seed(data, b',', None).unwrap();
        let index = index_from_seed(&seed);
        let out = dir.join("out");
        let opts = SplitOptions {
            format: SplitFormat::Csv,
            confirmed: false,
        };
        let res = split_table_by_column(
            data,
            &index,
            b',',
            1,
            &out,
            &opts,
            &dir.join("cache"),
            1,
            None,
            &|| false,
        )
        .unwrap();
        assert!(!res.cancelled);
        assert_eq!(res.rows, 4);
        assert_eq!(res.skipped_empty, 1);
        assert_eq!(res.file_count, 3);
        assert_eq!(res.files.len(), 3);
        assert!(out.join("A_B.csv").exists(), "slash sanitized");
        assert!(out.join("A_B-2.csv").exists(), "collision gets suffix");
        assert!(out.join("group_.csv").exists(), "reserved name escaped");
        let a = fs::read_to_string(out.join("A_B.csv")).unwrap();
        assert_eq!(a, "id,region\n1,A/B\n4,A/B\n");
        assert_eq!(
            fs::read_to_string(out.join("A_B-2.csv")).unwrap(),
            "id,region\n2,A:B\n"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn split_warns_over_500_groups_and_handles_many_files() {
        let dir = temp_dir("split-many");
        let mut text = String::from("id,group\n");
        for round in 0..2 {
            for i in 0..60 {
                text.push_str(&format!("{}-{round},g{i}\n", i * 2 + round));
            }
        }
        let data = text.as_bytes();
        let seed = build_seed(data, b',', None).unwrap();
        let index = index_from_seed(&seed);
        let out = dir.join("out");
        let opts = SplitOptions {
            format: SplitFormat::Csv,
            confirmed: false,
        };
        // 60 组超过 LRU 打开上限 16，验证句柄轮转后仍能写全。
        let res = split_table_by_column(
            data,
            &index,
            b',',
            1,
            &out,
            &opts,
            &dir.join("cache"),
            1,
            None,
            &|| false,
        )
        .unwrap();
        assert_eq!(res.file_count, 60);
        for i in [0usize, 17, 33, 59] {
            let file = out.join(format!("g{i}.csv"));
            let text = fs::read_to_string(&file).unwrap();
            assert!(text.contains(&format!("{}-0,g{i}", i * 2)), "missing row {i}");
            assert!(text.contains(&format!("{}-1,g{i}", i * 2 + 1)), "missing reopened row {i}");
        }

        let mut many = String::from("id,group\n");
        for i in 0..502 {
            many.push_str(&format!("{i},v{i}\n"));
        }
        let many_data = many.as_bytes();
        let many_seed = build_seed(many_data, b',', None).unwrap();
        let many_index = index_from_seed(&many_seed);
        let err = split_table_by_column(
            many_data,
            &many_index,
            b',',
            1,
            &dir.join("many"),
            &opts,
            &dir.join("cache"),
            2,
            None,
            &|| false,
        )
        .unwrap_err();
        assert_eq!(err, "SPLIT_TOO_MANY_GROUPS: 501");
        let confirmed = SplitOptions {
            format: SplitFormat::Csv,
            confirmed: true,
        };
        let res = split_table_by_column(
            many_data,
            &many_index,
            b',',
            1,
            &dir.join("many"),
            &confirmed,
            &dir.join("cache"),
            3,
            None,
            &|| false,
        )
        .unwrap();
        assert_eq!(res.file_count, 502);
        assert_eq!(res.rows, 502);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn split_to_xlsx_keeps_header_and_text_precision() {
        let dir = temp_dir("split-xlsx");
        let data = "id,region,code\n1,North,00123\n2,South,00456\n".as_bytes();
        let seed = build_seed(data, b',', None).unwrap();
        let index = index_from_seed(&seed);
        let out = dir.join("out");
        let opts = SplitOptions {
            format: SplitFormat::Xlsx,
            confirmed: false,
        };
        let res = split_table_by_column(
            data,
            &index,
            b',',
            1,
            &out,
            &opts,
            &dir.join("cache"),
            1,
            None,
            &|| false,
        )
        .unwrap();
        assert_eq!(res.file_count, 2);
        let north = out.join("North.xlsx");
        let range = read_sheet(&north);
        assert_eq!(
            range.get((0, 1)).cloned(),
            Some(Data::String("region".to_string()))
        );
        assert_eq!(
            range.get((1, 2)).cloned(),
            Some(Data::String("00123".to_string()))
        );
        assert_eq!(
            safe_group_filename("a/b:c*?\"<>|", "group"),
            "a_b_c______"
        );
        assert_eq!(safe_group_filename("  . ", "group"), "group");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn streaming_profiler_matches_slice_profiler_across_chunk_boundaries() {
        let dir = temp_dir("stream-profile");
        let path = dir.join("profile.csv");
        let mut data = String::from("id,note\n");
        for i in 0..70_000 {
            if i % 5_000 == 0 {
                data.push('\n');
            }
            data.push_str(&format!(
                "{i},\"line {i}\nquoted, \"\"q\"\" {}\"\r\n",
                "x".repeat(42)
            ));
        }
        fs::write(&path, &data).unwrap();
        let bytes = data.as_bytes();
        let slice = profile_column_bytes(bytes, b',', 1, None, &|| false, &|_| {});
        let streamed =
            profile_column_streaming(&path, 0, b',', 1, None, &|| false, &|_| {}).unwrap();
        assert_eq!(streamed, slice);
        assert_eq!(streamed.total_rows, 70_000);
        assert_eq!(streamed.unique, 70_000);
        let limited = profile_column_streaming(&path, 0, b',', 1, Some(120), &|| false, &|_| {})
            .unwrap();
        assert_eq!(limited.total_rows, 120);
        assert!(!limited.complete);
        let cancelled =
            profile_column_streaming(&path, 0, b',', 1, None, &|| true, &|_| {}).unwrap();
        assert!(cancelled.cancelled);
        let _ = fs::remove_dir_all(&dir);
    }

    // ── T2-1 双表 Diff ──────────────────────────────────────────────

    fn diff_fixture(name: &str, files: &[(&str, &str)]) -> PathBuf {
        let dir = temp_dir(name);
        for (file, body) in files {
            fs::write(dir.join(file), body).unwrap();
        }
        dir
    }

    fn keyed_opts(keys: &[&str]) -> DiffOptions {
        DiffOptions {
            mode: DiffMode::Keyed,
            key_columns: keys.iter().map(|k| (*k).to_string()).collect(),
            ignore_case: false,
        }
    }

    fn approx(actual: Option<f64>, expect: f64) -> bool {
        actual.is_some_and(|value| (value - expect).abs() < 1e-9)
    }

    #[test]
    fn diff_keyed_classifies_rows_regardless_of_order() {
        let dir = diff_fixture(
            "keyed",
            &[
                ("left.csv", "sku,qty,price\nA,10,100.00\nB,5,20\nC,7,30\n"),
                ("right.csv", "sku,qty,price\nB,4,22.00\nD,1,5\nA,10,100.00\n"),
            ],
        );
        let report = diff_tables(
            &dir.join("left.csv"),
            &dir.join("right.csv"),
            &keyed_opts(&["sku"]),
            &dir,
            [1, 2],
            None,
            &|| false,
        )
        .unwrap();
        assert_eq!(report.left_rows, 3);
        assert_eq!(report.right_rows, 3);
        assert_eq!(report.added, 1);
        assert_eq!(report.removed, 1);
        assert_eq!(report.modified, 1);
        assert_eq!(report.unchanged, 1);
        assert_eq!(report.columns, vec!["sku", "qty", "price"]);
        assert_eq!(report.duplicate_keys_left, 0);
        assert_eq!(report.duplicate_keys_right, 0);
        assert!(!report.details_truncated);

        let added = report
            .rows
            .iter()
            .find(|row| row.kind == DiffKind::Added)
            .unwrap();
        assert_eq!(added.key, "D");
        assert_eq!(added.values, vec!["D", "1", "5"]);
        let removed = report
            .rows
            .iter()
            .find(|row| row.kind == DiffKind::Removed)
            .unwrap();
        assert_eq!(removed.key, "C");

        let changed = report
            .rows
            .iter()
            .find(|row| row.kind == DiffKind::Modified)
            .unwrap();
        assert_eq!(changed.key, "B");
        assert!(changed.left_row.is_some() && changed.right_row.is_some());
        let qty = changed.cells.iter().find(|cell| cell.name == "qty").unwrap();
        assert_eq!((qty.old.as_str(), qty.new.as_str()), ("5", "4"));
        assert!(approx(qty.delta, -1.0));
        assert!(approx(qty.pct_change, -20.0));
        let price = changed.cells.iter().find(|cell| cell.name == "price").unwrap();
        assert!(approx(price.delta, 2.0));
        assert!(approx(price.pct_change, 10.0));
        // 摘要页的数值合计只统计真正改动的那一行（B），不是整表。
        assert_eq!(report.numeric_totals.len(), 2);
        let total = report
            .numeric_totals
            .iter()
            .find(|t| t.name == "price")
            .unwrap();
        assert!(approx(Some(total.old_sum), 20.0) && approx(Some(total.new_sum), 22.0));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn diff_spans_csv_and_xlsx_and_warns_on_duplicate_keys() {
        let dir = diff_fixture("xlsx", &[("left.csv", "id,amount\n1,10\n2,20\n3,30\n")]);
        let xlsx = dir.join("right.xlsx");
        let mut workbook = Workbook::new();
        {
            let ws = workbook.add_worksheet();
            ws.write_string(0, 0, "id").unwrap();
            ws.write_string(0, 1, "amount").unwrap();
            ws.write_string(1, 0, "2").unwrap();
            ws.write_string(1, 1, "25").unwrap();
            ws.write_string(2, 0, "2").unwrap();
            ws.write_string(2, 1, "99").unwrap();
            ws.write_string(3, 0, "9").unwrap();
            ws.write_string(3, 1, "90").unwrap();
        }
        workbook.save(&xlsx).unwrap();

        let report = diff_tables(
            &dir.join("left.csv"),
            &xlsx,
            &keyed_opts(&["id"]),
            &dir,
            [3, 4],
            None,
            &|| false,
        )
        .unwrap();
        assert_eq!(report.added, 1, "id 9 只在右表");
        assert_eq!(report.removed, 2, "id 1 与 3 只在左表");
        assert_eq!(report.modified, 1, "id 2 的金额变了");
        assert_eq!(report.right_rows, 3);
        // 右表重复键第二次出现不得被当成新行静默吞掉。
        assert_eq!(report.duplicate_keys_right, 1);
        assert_eq!(
            report
                .rows
                .iter()
                .filter(|row| row.kind == DiffKind::Modified)
                .count(),
            1
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn canonical_number_folds_trailing_zeros_but_keeps_text_ids() {
        assert_eq!(canonical_number("1250.50").as_deref(), Some("1250.5"));
        assert_eq!(canonical_number("-0.00").as_deref(), Some("0"));
        assert_eq!(canonical_number("1000.00").as_deref(), Some("1000"));
        assert_eq!(canonical_number("75").as_deref(), Some("75"));
        assert_eq!(canonical_number("00123"), None);
        assert_eq!(canonical_number("12345678901234567890"), None);
        assert_eq!(canonical_number("SKU-001"), None);
    }

    #[test]
    fn diff_treats_formatted_numbers_as_equal_across_csv_and_xlsx() {
        // CSV 原文 1250.50 / 75.00 / 1000.00，xlsx 底层同值浮点：跨格式比对不得误报改动。
        let dir = diff_fixture(
            "numeric-format",
            &[(
                "left.csv",
                "id,amount,qty\nA,1250.50,75.00\nB,1000.00,-0.50\nC,12.30,4\n",
            )],
        );
        let xlsx = dir.join("right.xlsx");
        let mut workbook = Workbook::new();
        {
            let ws = workbook.add_worksheet();
            ws.write_string(0, 0, "id").unwrap();
            ws.write_string(0, 1, "amount").unwrap();
            ws.write_string(0, 2, "qty").unwrap();
            ws.write_string(1, 0, "B").unwrap();
            ws.write_number(1, 1, 1000.0).unwrap();
            ws.write_number(1, 2, -0.5).unwrap();
            ws.write_string(2, 0, "A").unwrap();
            ws.write_number(2, 1, 1250.5).unwrap();
            ws.write_number(2, 2, 75.0).unwrap();
            ws.write_string(3, 0, "C").unwrap();
            ws.write_number(3, 1, 12.3).unwrap();
            ws.write_number(3, 2, 4.0).unwrap();
        }
        workbook.save(&xlsx).unwrap();

        let report = diff_tables(
            &dir.join("left.csv"),
            &xlsx,
            &keyed_opts(&["id"]),
            &dir,
            [31, 32],
            None,
            &|| false,
        )
        .unwrap();
        assert_eq!(report.modified, 0);
        assert_eq!(report.unchanged, 3);
        assert!(report.rows.is_empty());
        assert!(report.numeric_totals.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn diff_key_display_keeps_original_case_with_ignore_case() {
        let dir = diff_fixture(
            "key-case",
            &[
                ("left.csv", "sku,amount\nAbC,1\nDeF,2\nGhI,3\n"),
                ("right.csv", "sku,amount\nabc,1\ndef,5\nxyz,7\n"),
            ],
        );
        let opts = DiffOptions {
            mode: DiffMode::Keyed,
            key_columns: vec!["sku".to_string()],
            ignore_case: true,
        };
        let report = diff_tables(
            &dir.join("left.csv"),
            &dir.join("right.csv"),
            &opts,
            &dir,
            [33, 34],
            None,
            &|| false,
        )
        .unwrap();
        assert_eq!(
            (report.unchanged, report.modified, report.added, report.removed),
            (1, 1, 1, 1)
        );
        let key_of = |kind: DiffKind| -> String {
            report
                .rows
                .iter()
                .find(|row| row.kind == kind)
                .map(|row| row.key.clone())
                .unwrap()
        };
        assert_eq!(key_of(DiffKind::Modified), "DeF");
        assert_eq!(key_of(DiffKind::Removed), "GhI");
        assert_eq!(key_of(DiffKind::Added), "xyz");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn diff_row_order_mode_and_ignore_case() {
        let dir = diff_fixture(
            "row-order",
            &[
                ("left.csv", "a,b\n1,x\n2,y\n3,z\n"),
                ("right.csv", "a,b\n1,x\n2,Y\n"),
            ],
        );
        let positional = DiffOptions {
            mode: DiffMode::RowOrder,
            key_columns: Vec::new(),
            ignore_case: false,
        };
        let strict = diff_tables(
            &dir.join("left.csv"),
            &dir.join("right.csv"),
            &positional,
            &dir,
            [5, 6],
            None,
            &|| false,
        )
        .unwrap();
        assert_eq!((strict.modified, strict.removed, strict.added, strict.unchanged), (1, 1, 0, 1));
        assert!(strict.rows.iter().all(|row| row.key.is_empty()));

        let folded = diff_tables(
            &dir.join("left.csv"),
            &dir.join("right.csv"),
            &DiffOptions {
                mode: DiffMode::RowOrder,
                key_columns: Vec::new(),
                ignore_case: true,
            },
            &dir,
            [7, 8],
            None,
            &|| false,
        )
        .unwrap();
        assert_eq!((folded.modified, folded.unchanged), (0, 2));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn diff_reports_orphan_columns_and_rejects_bad_keys() {
        let dir = diff_fixture(
            "guards",
            &[
                ("left.csv", "id,amount,note\n1,10,a\n"),
                ("right.csv", "id,amount,extra\n1,10,x\n"),
                ("other.csv", "k,v\n1,2\n"),
            ],
        );
        let report = diff_tables(
            &dir.join("left.csv"),
            &dir.join("right.csv"),
            &keyed_opts(&["id"]),
            &dir,
            [9, 10],
            None,
            &|| false,
        )
        .unwrap();
        assert_eq!(report.columns_only_left, vec!["note"]);
        assert_eq!(report.columns_only_right, vec!["extra"]);
        assert_eq!((report.modified, report.unchanged), (0, 1));

        let missing = diff_tables(
            &dir.join("left.csv"),
            &dir.join("right.csv"),
            &keyed_opts(&["nope"]),
            &dir,
            [11, 12],
            None,
            &|| false,
        )
        .unwrap_err();
        assert_eq!(missing, "KEY_NOT_FOUND: nope");

        let empty = diff_tables(
            &dir.join("left.csv"),
            &dir.join("right.csv"),
            &keyed_opts(&[]),
            &dir,
            [13, 14],
            None,
            &|| false,
        )
        .unwrap_err();
        assert_eq!(empty, "KEY_REQUIRED");

        let many = diff_tables(
            &dir.join("left.csv"),
            &dir.join("right.csv"),
            &keyed_opts(&["id", "amount", "note"]),
            &dir,
            [15, 16],
            None,
            &|| false,
        )
        .unwrap_err();
        assert_eq!(many, "KEY_TOO_MANY");

        let none_in_common = diff_tables(
            &dir.join("left.csv"),
            &dir.join("other.csv"),
            &keyed_opts(&["id"]),
            &dir,
            [17, 18],
            None,
            &|| false,
        )
        .unwrap_err();
        assert_eq!(none_in_common, "NO_COMMON_COLUMNS");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn diff_honours_cancellation_and_preview_row_cap() {
        let dir = diff_fixture(
            "cancel",
            &[
                ("left.csv", "id,v\n1,1\n2,2\n3,3\n"),
                ("right.csv", "id,v\n1,1\n2,9\n3,3\n"),
            ],
        );
        let cancelled = diff_tables(
            &dir.join("left.csv"),
            &dir.join("right.csv"),
            &keyed_opts(&["id"]),
            &dir,
            [19, 20],
            None,
            &|| true,
        )
        .unwrap();
        assert!(cancelled.cancelled);
        assert_eq!(cancelled.left_rows, 0);

        // 试用态只比前 2 行：第 3 行的改动不应出现，且界面能标注截断。
        let capped = diff_tables(
            &dir.join("left.csv"),
            &dir.join("right.csv"),
            &keyed_opts(&["id"]),
            &dir,
            [21, 22],
            Some(2),
            &|| false,
        )
        .unwrap();
        assert!(capped.preview_limited);
        assert_eq!(capped.left_rows, 2);
        assert_eq!(capped.right_rows, 2);
        assert_eq!(capped.modified, 1);
        assert_eq!(capped.unchanged, 1);
        assert_eq!(capped.added, 0, "截断之外的行不参与比对，也不被当成新增");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn export_diff_audit_round_trips_through_a_real_xlsx() {
        let dir = diff_fixture(
            "audit",
            &[
                ("left.csv", "sku,qty\nA,5\nB,1\n"),
                ("right.csv", "sku,qty\nA,4\nC,7\n"),
            ],
        );
        let report = diff_tables(
            &dir.join("left.csv"),
            &dir.join("right.csv"),
            &keyed_opts(&["sku"]),
            &dir,
            [23, 24],
            None,
            &|| false,
        )
        .unwrap();
        let dest = dir.join("audit.xlsx");
        let out = export_diff_audit(&report, &dest).unwrap();
        assert_eq!(out.detail_rows, 3);
        assert!(out.bytes > 0);
        assert!(!dest.with_extension("xlsx.tmp").exists());

        let mut workbook = calamine::open_workbook_auto(&dest).unwrap();
        assert_eq!(workbook.sheet_names(), vec!["Summary", "Changes"]);
        let summary = workbook.worksheet_range("Summary").unwrap();
        let cell = |r: usize, c: usize| -> String {
            match summary.get((r, c)) {
                Some(Data::String(s)) => s.clone(),
                Some(other) => other.to_string(),
                None => String::new(),
            }
        };
        let label_row = |want: &str| -> usize {
            (0..summary.get_size().0).find(|&r| cell(r, 0) == want).unwrap()
        };
        assert_eq!(cell(label_row("Added"), 1), "1");
        assert_eq!(cell(label_row("Removed"), 1), "1");
        assert_eq!(cell(label_row("Modified"), 1), "1");
        assert_eq!(cell(label_row("Key columns"), 1), "sku");
        assert!(
            matches!(summary.get((label_row("Added"), 1)), Some(Data::Float(_))),
            "Summary 计数应写成数值单元格，便于在 Excel 里直接统计"
        );

        let changes = workbook.worksheet_range("Changes").unwrap();
        assert_eq!(cell_at(&changes, 0, 0), "status");
        // status / key / left_row / right_row / sku / qty / changes
        assert_eq!(cell_at(&changes, 0, 4), "sku");
        assert_eq!(cell_at(&changes, 0, 6), "changes");
        let kinds: Vec<String> = (1..changes.get_size().0)
            .map(|r| cell_at(&changes, r, 0))
            .collect();
        assert_eq!(kinds, vec!["modified", "added", "removed"]);
        let detail = cell_at(&changes, 1, 6);
        assert!(detail.contains("qty: 5 → 4"), "实际：{detail}");
        assert!(detail.contains("-20.0%"), "实际：{detail}");
        // 主键列在前，值列全部按文本存，前导零与长编号不被 Excel 吃掉。
        assert_eq!(cell_at(&changes, 1, 1), "A");
        let _ = fs::remove_dir_all(&dir);
    }

    fn cell_at(range: &calamine::Range<Data>, r: usize, c: usize) -> String {
        match range.get((r, c)) {
            Some(Data::String(s)) => s.clone(),
            Some(other) => other.to_string(),
            None => String::new(),
        }
    }

    #[test]
    fn recommend_diff_keys_prefers_unique_columns() {
        let rows: String = (0..500)
            .map(|i| format!("SKU-{i:04},row {i}\n"))
            .collect();
        let dir = diff_fixture(
            "recommend",
            &[
                ("left.csv", &format!("sku,name\n{rows}")),
                ("right.csv", &format!("sku,name\n{rows}")),
            ],
        );
        let picks = recommend_diff_keys(&dir.join("left.csv"), &dir.join("right.csv"), &dir, [25, 26])
            .unwrap();
        assert_eq!(picks[0].column, "sku");
        assert!((picks[0].uniqueness - 1.0).abs() < 1e-9);
        assert!((picks[1].uniqueness - 1.0).abs() < 1e-9 || picks[1].column == "name");
        assert_eq!(picks[0].sampled_rows, 500);
        assert_eq!(picks[0].empty_values, 0);
        let _ = fs::remove_dir_all(&dir);
    }
}
