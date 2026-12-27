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
use rust_xlsxwriter::{ExcelDateTime, Format, Workbook, Worksheet};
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
    matches!(
        ext.as_str(),
        "xlsx" | "xls" | "xlsb" | "ods" | "json" | "jsonl"
    )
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
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnFilter {
    pub column: usize,
    pub op: FilterOp,
    #[serde(default)]
    pub value: String,
}

fn filter_matches_field(value: &str, filter: &ColumnFilter, needle_lower: &str) -> bool {
    match filter.op {
        FilterOp::NonEmpty => !value.is_empty(),
        FilterOp::Contains => {
            if filter.value.is_empty() {
                return true;
            }
            if value.is_ascii() && needle_lower.is_ascii() {
                value.to_ascii_lowercase().contains(needle_lower)
            } else {
                value.to_lowercase().contains(needle_lower)
            }
        }
        FilterOp::Equals => {
            if value.is_ascii() && filter.value.is_ascii() {
                value.eq_ignore_ascii_case(&filter.value)
            } else {
                value.to_lowercase() == filter.value.to_lowercase()
            }
        }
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

fn write_csv_row<W: Write>(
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

struct XlsxLayout {
    header: Vec<String>,
    columns: usize,
    modes: Vec<ColumnType>,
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

fn scan_xlsx_layout(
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
pub fn export_xlsx(
    data: &[u8],
    in_delimiter: u8,
    dest: &Path,
    include_header: bool,
    row_limit: Option<u64>,
    overrides: &[ColumnOverride],
) -> Result<ExportResult, String> {
    let layout = scan_xlsx_layout(data, in_delimiter, row_limit, None, overrides)?;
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
        locked: locked as u64,
        images: images as u64,
        converted,
        reasons,
        changes,
        truncated,
    } = output.report;
    Ok(RescueResult {
        path: dest.to_string_lossy().into_owned(),
        bytes,
        sheets,
        locked,
        images,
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
        let res = export_xlsx(src, b',', &dest, true, None, &[]).unwrap();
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
        let res = export_xlsx(src, b',', &over_dest, true, None, &overrides).unwrap();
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
        let res = export_xlsx(src, b',', &dest, true, None, &[]).unwrap();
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
        let res = export_xlsx(&bytes, b',', &dest, true, None, &[]).unwrap();
        assert_eq!(res.rows, 2_000);
        let range = read_sheet(&dest);
        assert_eq!(range.get((0, 0)).cloned(), Some(Data::String("Order ID".to_string())));

        let limited = dir.join("limited.xlsx");
        let res = export_xlsx(&bytes, b',', &limited, false, Some(100), &[]).unwrap();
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
        let res = export_xlsx(b"id,name\n", b',', &dest, true, None, &[]).unwrap();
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
        let res = export_xlsx(wide.as_bytes(), b',', &wide_dest, true, None, &[]).unwrap();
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
        let err = export_xlsx(too_wide.as_bytes(), b',', &too_wide_dest, true, None, &[]).unwrap_err();
        assert_eq!(err, "TOO_MANY_COLUMNS");
        assert!(!too_wide_dest.exists());

        let huge = format!("id,note\n1,{}\n", "x".repeat(33_000));
        let huge_dest = dir.join("huge.xlsx");
        let err = export_xlsx(huge.as_bytes(), b',', &huge_dest, true, None, &[]).unwrap_err();
        assert!(err.starts_with("XLSX_WRITE_ERROR"));
        assert!(!huge_dest.exists());
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().contains("rocktier-tmp"))
            .collect();
        assert!(leftovers.is_empty());

        let missing_dest = dir.join("missing-subdir").join("out.xlsx");
        let err = export_xlsx(b"id\n1\n", b',', &missing_dest, true, None, &[]).unwrap_err();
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
}
