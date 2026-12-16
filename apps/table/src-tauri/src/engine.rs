//! Rocktier Table 的纯逻辑引擎：源准备（mmap / 编码转码缓存）、RFC 4180 记录解析、
//! 稀疏锚点索引、行读取、查找、CSV/TSV 导出与离线样本生成。
//!
//! 刻意不依赖 Tauri：便于 `cargo test` 直接覆盖，也便于未来复用到其他入口。
//! 所有导出与读取都按字节切片进行，不把整张表读进内存。

use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

/// 免费预览的数据行数上限。
pub const FREE_ROW_LIMIT: u64 = 10_000;
/// 稀疏索引锚点间距（数据行）。
pub const ANCHOR_STRIDE: u64 = 1_000;
/// 首屏同步解析的数据行数。
pub const HEAD_ROWS: usize = 200;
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
        }
    }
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
            if std::str::from_utf8(&mmap[skip..]).is_ok() {
                let delimiter = match forced_delimiter {
                    Some(d) => d,
                    None => sniff_delimiter(&mmap[skip..], delimiter_hint(path)),
                };
                return Ok(Source {
                    backing: Backing::Mmap(mmap),
                    skip,
                    encoding: "UTF-8".to_string(),
                    delimiter,
                    size: file_size,
                    temp_path: None,
                });
            }
            drop(mmap);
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
        if bom_enc == encoding_rs::UTF_8 && looks_like_utf8(&raw[bom_len..], true) {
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
        temp_path: Some(temp_path),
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
    let candidates = [b',', b'\t', b';', b'|'];
    let mut best = hint.unwrap_or(b',');
    let mut best_score = -1.0f64;
    for &delim in &candidates {
        let mut counts: Vec<usize> = Vec::new();
        let mut offset = 0usize;
        while offset < data.len() && counts.len() < 30 {
            let Some((fields, next)) = parse_record(data, offset, delim) else {
                break;
            };
            if next <= offset {
                break;
            }
            offset = next;
            if fields.len() == 1 && fields[0].is_empty() {
                continue;
            }
            counts.push(fields.len());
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
        if total_rows % ANCHOR_STRIDE == 0 {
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
        match parse_record(data, offset, delimiter) {
            Some((row, next)) => {
                if !is_blank_record(&row) {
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
        if total_rows % ANCHOR_STRIDE == 0 {
            anchors.push(Anchor {
                row: total_rows,
                offset: record_start as u64,
            });
        }
        if row.len() != header_len {
            warnings += 1;
        }
        if row.len() > columns {
            columns = row.len();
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

// ── 导出 ────────────────────────────────────────────────────────────

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub path: String,
    pub rows: u64,
    pub bytes: u64,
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
}
