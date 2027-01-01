//! Table M2 五组魔鬼压测基准二进制（通过 `cargo run --release --example table-bench` 调用）。
//!
//! 用法：
//!   table-bench generate --work-dir DIR
//!   table-bench run --work-dir DIR [--report FILE]
//!
//! 大文件只在临时目录流式生成，不入库；`run` 输出 JSON 报告并按 PRD §8 预算做阈值门禁。

use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use calamine::{Data, Reader};
use rocktier_table_lib::engine::{self, ColumnOverride, ColumnType, IndexState};
use serde_json::{json, Value};

const BIG_ROWS: u64 = 10_000_000;
const BIG_HEADER: &str = "Order ID,Order Date,Region,City,Product,Units,Unit Price,Revenue,Customer,Status,Channel\n";

const THRESHOLD_FIRST_SCREEN_MS: f64 = 200.0;
const THRESHOLD_INDEX_MS: f64 = 10_000.0;
const THRESHOLD_PEAK_RSS_MB: f64 = 300.0;
const THRESHOLD_JUMP_P95_MS: f64 = 50.0;
const THRESHOLD_JUMP_MAX_MS: f64 = 100.0;
const THRESHOLD_SINGLE_LINE_MS: f64 = 2_000.0;

const DIRTY_CSV: &str = "id,note,extra,wide\r\n1,\"line1\nline2\",a\r\n2,\"said \"\"hi\"\"\",b\n3,\"semi;tab\tcomma,here\",c\r4,short\r\n5;alpha;beta\n6,\"extra1\",x,e5,e6,e7\n7,\"unclosed quote";

const PROTECT_CSV: &str = "postcode,id_card,order_no,amount,joined,hello,mixed_code,long_digits,note\n001234,110105194912310021,12345678901234567890,1234.50,2025-01-02,hello,1E5,1234567890123456,abc\n00123,110105194912310022,12345678901234567891,89.99,2025-02-03,world,0012-03,1234567890123457,def\n";

struct Options {
    work_dir: PathBuf,
    report: Option<PathBuf>,
}

impl Options {
    fn parse(args: &[String]) -> Result<Self, String> {
        let mut work_dir: Option<PathBuf> = None;
        let mut report: Option<PathBuf> = None;
        let mut i = 0usize;
        while i < args.len() {
            match args[i].as_str() {
                "--work-dir" => {
                    i += 1;
                    let value = args.get(i).ok_or_else(|| "MISSING_WORK_DIR".to_string())?;
                    work_dir = Some(PathBuf::from(value));
                }
                "--report" => {
                    i += 1;
                    let value = args.get(i).ok_or_else(|| "MISSING_REPORT_PATH".to_string())?;
                    report = Some(PathBuf::from(value));
                }
                other => return Err(format!("UNKNOWN_ARG: {other}")),
            }
            i += 1;
        }
        Ok(Options {
            work_dir: work_dir.ok_or_else(|| "MISSING_WORK_DIR".to_string())?,
            report,
        })
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let code = match args.get(1).map(String::as_str) {
        Some("generate") => match Options::parse(&args[2..]) {
            Ok(options) => cli_generate(&options),
            Err(err) => {
                eprintln!("{err}");
                2
            }
        },
        Some("run") => match Options::parse(&args[2..]) {
            Ok(options) => cli_run(&options),
            Err(err) => {
                eprintln!("{err}");
                2
            }
        },
        _ => {
            eprintln!("usage: table-bench <generate|run> --work-dir DIR [--report FILE]");
            2
        }
    };
    std::process::exit(code);
}

fn fnv_update(hash: &mut u64, bytes: &[u8]) {
    for &byte in bytes {
        *hash ^= u64::from(byte);
        *hash = hash.wrapping_mul(0x100000001b3);
    }
}

fn fnv_of(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf29ce484222325u64;
    fnv_update(&mut hash, bytes);
    hash
}

fn fnv_hex(hash: u64) -> String {
    format!("{hash:016x}")
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn format_big_row(i: u64, out: &mut String) {
    const REGIONS: [(&str, [&str; 4]); 4] = [
        ("North America", ["New York", "Austin", "Seattle", "Toronto"]),
        ("Europe", ["London", "Berlin", "Paris", "Amsterdam"]),
        ("Asia Pacific", ["Tokyo", "Singapore", "Sydney", "Seoul"]),
        ("Latin America", ["Sao Paulo", "Mexico City", "Bogota", "Santiago"]),
    ];
    const PRODUCTS: [(&str, u64); 8] = [
        ("Standing Desk", 42_900),
        ("Ergo Chair", 28_900),
        ("4K Monitor", 34_900),
        ("Mechanical Keyboard", 12_900),
        ("USB-C Dock", 17_900),
        ("Desk Lamp", 5_900),
        ("Monitor Arm", 8_900),
        ("Cable Kit", 2_900),
    ];
    const CUSTOMERS: [&str; 8] = [
        "Nguyen, An",
        "Smith, Jordan",
        "Garcia, Maria",
        "Okafor, Ada",
        "Kowalski, Jan",
        "Tanaka, Yui",
        "Silva, Lucas",
        "Brown, Sam",
    ];
    const STATUSES: [&str; 6] = ["Paid", "Shipped", "Delivered", "Pending", "Refunded", "Processing"];
    const CHANNELS: [&str; 4] = ["Online Store", "Retail Partner", "Direct Sales", "Marketplace"];

    let region_idx = (i % 4) as usize;
    let city_idx = ((i / 4) % 4) as usize;
    let product_idx = ((i / 16) % 8) as usize;
    let units = (i % 25) + 1;
    let price_cents = PRODUCTS[product_idx].1;
    let revenue_cents = price_cents * units;
    let customer = CUSTOMERS[((i / 3) % 8) as usize];
    let status = STATUSES[((i / 2) % 6) as usize];
    let channel = CHANNELS[((i / 5) % 4) as usize];
    let month = (i % 12) + 1;
    let day = (i % 28) + 1;

    out.clear();
    writeln!(
        out,
        "ORD-{:07},2025-{:02}-{:02},{},{},{},{},{}.{:02},{}.{:02},\"{}\",{},{}",
        i + 1,
        month,
        day,
        REGIONS[region_idx].0,
        REGIONS[region_idx].1[city_idx],
        PRODUCTS[product_idx].0,
        units,
        price_cents / 100,
        price_cents % 100,
        revenue_cents / 100,
        revenue_cents % 100,
        customer,
        status,
        channel
    )
    .unwrap();
}

fn generate_big_csv(path: &Path) -> Result<(u64, u64), String> {
    let file = File::create(path).map_err(|e| format!("IO_ERROR: {e}"))?;
    let mut writer = BufWriter::with_capacity(1024 * 1024, file);
    let mut hash = 0xcbf29ce484222325u64;
    let mut bytes_written = 0u64;
    writer
        .write_all(BIG_HEADER.as_bytes())
        .map_err(|e| format!("IO_ERROR: {e}"))?;
    fnv_update(&mut hash, BIG_HEADER.as_bytes());
    bytes_written += BIG_HEADER.len() as u64;
    let mut line = String::with_capacity(256);
    for i in 0..BIG_ROWS {
        format_big_row(i, &mut line);
        writer
            .write_all(line.as_bytes())
            .map_err(|e| format!("IO_ERROR: {e}"))?;
        fnv_update(&mut hash, line.as_bytes());
        bytes_written += line.len() as u64;
    }
    writer.flush().map_err(|e| format!("IO_ERROR: {e}"))?;
    Ok((bytes_written, hash))
}

fn build_utf8_text(long: bool) -> String {
    const ROWS: [&str; 3] = [
        "张三,北京,你好 😀\n",
        "田中太郎,東京,日本語テスト\n",
        "李四,上海,こんにちは 🚀\n",
    ];
    let mut text = String::from("姓名,城市,备注\n");
    let repeat = if long { 2_000 } else { 1 };
    for _ in 0..repeat {
        for row in ROWS {
            text.push_str(row);
        }
    }
    text
}

fn build_gbk_text(long: bool) -> String {
    const ROWS: [&str; 3] = [
        "张三,北京,你好世界\n",
        "李四,東京,日本語\n",
        "王五,上海,数据表测试\n",
    ];
    let mut text = String::from("姓名,城市,备注\n");
    let repeat = if long { 4_000 } else { 1 };
    for _ in 0..repeat {
        for row in ROWS {
            text.push_str(row);
        }
    }
    text
}

fn utf16le_with_bom(text: &str) -> Vec<u8> {
    let mut bytes = vec![0xFF, 0xFE];
    for unit in text.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    bytes
}

fn write_fixture_file(path: &Path, bytes: &[u8]) -> Result<Value, String> {
    fs::write(path, bytes).map_err(|e| format!("IO_ERROR: {e}"))?;
    Ok(json!({
        "bytes": bytes.len(),
        "fnv1a64": fnv_hex(fnv_of(bytes)),
    }))
}

fn cli_generate(options: &Options) -> i32 {
    if let Err(err) = generate_fixtures(&options.work_dir) {
        eprintln!("generate failed: {err}");
        return 1;
    }
    println!("fixtures generated in {}", options.work_dir.display());
    0
}

fn generate_fixtures(work_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(work_dir).map_err(|e| format!("IO_ERROR: {e}"))?;
    let (big_bytes, big_hash) = generate_big_csv(&work_dir.join("big_10m.csv"))?;
    println!("generated big_10m.csv ({big_bytes} bytes)");

    let mut files = serde_json::Map::new();
    files.insert(
        "dirty.csv".to_string(),
        write_fixture_file(&work_dir.join("dirty.csv"), DIRTY_CSV.as_bytes())?,
    );
    files.insert(
        "protect.csv".to_string(),
        write_fixture_file(&work_dir.join("protect.csv"), PROTECT_CSV.as_bytes())?,
    );

    let utf8_short = build_utf8_text(false);
    let utf8_long = build_utf8_text(true);
    let gbk_short = build_gbk_text(false);
    let gbk_long = build_gbk_text(true);

    let mut utf8_bom_short: Vec<u8> = vec![0xEF, 0xBB, 0xBF];
    utf8_bom_short.extend_from_slice(utf8_short.as_bytes());
    files.insert(
        "utf8_bom_short.csv".to_string(),
        write_fixture_file(&work_dir.join("utf8_bom_short.csv"), &utf8_bom_short)?,
    );
    let mut utf8_bom_long: Vec<u8> = vec![0xEF, 0xBB, 0xBF];
    utf8_bom_long.extend_from_slice(utf8_long.as_bytes());
    files.insert(
        "utf8_bom_long.csv".to_string(),
        write_fixture_file(&work_dir.join("utf8_bom_long.csv"), &utf8_bom_long)?,
    );

    let (gbk_short_bytes, _, gbk_short_err) = encoding_rs::GBK.encode(&gbk_short);
    if gbk_short_err {
        return Err("GBK_SHORT_ENCODE_FAILED".to_string());
    }
    files.insert(
        "gbk_short.csv".to_string(),
        write_fixture_file(&work_dir.join("gbk_short.csv"), &gbk_short_bytes)?,
    );
    let (gbk_long_bytes, _, gbk_long_err) = encoding_rs::GBK.encode(&gbk_long);
    if gbk_long_err {
        return Err("GBK_LONG_ENCODE_FAILED".to_string());
    }
    files.insert(
        "gbk_long.csv".to_string(),
        write_fixture_file(&work_dir.join("gbk_long.csv"), &gbk_long_bytes)?,
    );

    files.insert(
        "utf16le_short.csv".to_string(),
        write_fixture_file(
            &work_dir.join("utf16le_short.csv"),
            &utf16le_with_bom(&utf8_short),
        )?,
    );
    files.insert(
        "utf16le_long.csv".to_string(),
        write_fixture_file(
            &work_dir.join("utf16le_long.csv"),
            &utf16le_with_bom(&utf8_long),
        )?,
    );

    let meta = json!({
        "schema": 1,
        "big": {
            "path": "big_10m.csv",
            "rows": BIG_ROWS,
            "bytes": big_bytes,
            "fnv1a64": fnv_hex(big_hash),
        },
        "files": Value::Object(files),
    });
    let text = serde_json::to_string_pretty(&meta).map_err(|e| e.to_string())?;
    fs::write(work_dir.join("fixtures.json"), text).map_err(|e| format!("IO_ERROR: {e}"))?;
    Ok(())
}

struct MemMonitor {
    stop: Arc<AtomicBool>,
    peak_kb: Arc<AtomicU64>,
    handle: Option<JoinHandle<()>>,
}

impl MemMonitor {
    fn start() -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let peak_kb = Arc::new(AtomicU64::new(0));
        let handle = spawn_memory_sampler(stop.clone(), peak_kb.clone());
        MemMonitor {
            stop,
            peak_kb,
            handle,
        }
    }

    fn finish(mut self) -> Option<f64> {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
        let kb = self.peak_kb.load(Ordering::Relaxed);
        if kb == 0 {
            None
        } else {
            Some(kb as f64 / 1024.0)
        }
    }
}

#[cfg(any(unix, windows))]
fn spawn_memory_sampler(stop: Arc<AtomicBool>, peak_kb: Arc<AtomicU64>) -> Option<JoinHandle<()>> {
    Some(std::thread::spawn(move || loop {
        if let Some(kb) = process_memory_kb() {
            peak_kb.fetch_max(kb, Ordering::Relaxed);
        }
        if stop.load(Ordering::Relaxed) {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }))
}

#[cfg(not(any(unix, windows)))]
fn spawn_memory_sampler(_stop: Arc<AtomicBool>, _peak_kb: Arc<AtomicU64>) -> Option<JoinHandle<()>> {
    None
}

#[cfg(unix)]
fn process_memory_kb() -> Option<u64> {
    let pid = std::process::id().to_string();
    let output = std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", pid.as_str()])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse::<u64>()
        .ok()
}

#[cfg(windows)]
mod win_mem {
    use std::ffi::c_void;

    #[repr(C)]
    #[allow(dead_code)]
    pub struct ProcessMemoryCounters {
        pub cb: u32,
        pub page_fault_count: u32,
        pub peak_working_set_size: usize,
        pub working_set_size: usize,
        pub quota_peak_paged_pool_usage: usize,
        pub quota_paged_pool_usage: usize,
        pub quota_peak_non_paged_pool_usage: usize,
        pub quota_non_paged_pool_usage: usize,
        pub pagefile_usage: usize,
        pub peak_pagefile_usage: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        pub fn GetCurrentProcess() -> *mut c_void;
        pub fn K32GetProcessMemoryInfo(
            process: *mut c_void,
            counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> i32;
    }
}

#[cfg(windows)]
fn process_memory_kb() -> Option<u64> {
    let mut counters: win_mem::ProcessMemoryCounters = unsafe { std::mem::zeroed() };
    counters.cb = std::mem::size_of::<win_mem::ProcessMemoryCounters>() as u32;
    let cb = counters.cb;
    // SAFETY: pseudo handle is always valid for the current process; struct matches PROCESS_MEMORY_COUNTERS.
    let ok = unsafe {
        win_mem::K32GetProcessMemoryInfo(win_mem::GetCurrentProcess(), &mut counters, cb)
    };
    if ok == 0 {
        None
    } else {
        Some((counters.peak_working_set_size / 1024) as u64)
    }
}

struct GroupOutcome {
    id: u32,
    name: &'static str,
    metrics: Value,
    checks: Vec<String>,
    failures: Vec<String>,
}

impl GroupOutcome {
    fn new(id: u32, name: &'static str) -> Self {
        GroupOutcome {
            id,
            name,
            metrics: json!({}),
            checks: Vec::new(),
            failures: Vec::new(),
        }
    }

    fn check(&mut self, ok: bool, description: impl Into<String>) {
        let description = description.into();
        if ok {
            self.checks.push(description);
        } else {
            self.failures.push(description.clone());
            self.checks.push(format!("FAIL: {description}"));
        }
    }

    fn fail(&mut self, description: impl Into<String>) {
        self.failures.push(description.into());
    }

    fn finish(mut self) -> Value {
        if !self.failures.is_empty() && self.checks.is_empty() {
            self.checks.push("FAIL".to_string());
        }
        json!({
            "id": self.id,
            "name": self.name,
            "passed": self.failures.is_empty(),
            "metrics": self.metrics,
            "checks": self.checks,
            "failures": self.failures,
        })
    }
}

fn cache_entry_count(dir: &Path) -> usize {
    fs::read_dir(dir).map(|entries| entries.count()).unwrap_or(0)
}

fn index_from_seed(seed: &engine::Seed) -> IndexState {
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

fn expected_big_row(i: u64) -> Vec<String> {
    let mut line = String::new();
    format_big_row(i, &mut line);
    engine::parse_record(line.as_bytes(), 0, b',')
        .map(|(fields, _)| fields)
        .unwrap_or_default()
}

fn run_group1(work_dir: &Path, out: &mut GroupOutcome) {
    if let Err(err) = run_group1_inner(work_dir, out) {
        out.fail(format!("unexpected error: {err}"));
    }
}

fn run_group1_inner(work_dir: &Path, out: &mut GroupOutcome) -> Result<(), String> {
    let path = work_dir.join("big_10m.csv");
    let meta = fs::metadata(&path).map_err(|e| format!("IO_ERROR: {e}"))?;
    out.check(
        meta.len() >= 1_000_000_000,
        format!("fixture size {} bytes >= 1GB", meta.len()),
    );
    let cache = work_dir.join("cache1");
    let _ = fs::remove_dir_all(&cache);
    fs::create_dir_all(&cache).map_err(|e| format!("IO_ERROR: {e}"))?;

    let t0 = Instant::now();
    let source = engine::prepare_source(&path, None, None, &cache, 100)?;
    let seed = engine::build_seed(source.data(), source.delimiter, None)?;
    let mut index = index_from_seed(&seed);
    let first_rows = engine::get_rows(source.data(), &index, source.delimiter, 0, engine::HEAD_ROWS);
    let first_screen_ms = t0.elapsed().as_secs_f64() * 1000.0;

    out.check(source.encoding == "UTF-8", format!("encoding {}", source.encoding));
    out.check(source.delimiter == b',', "delimiter comma");
    out.check(seed.header.len() == 11, format!("header columns {}", seed.header.len()));
    out.check(seed.head_rows.len() == engine::HEAD_ROWS, "seed head rows populated");
    out.check(first_rows.len() == engine::HEAD_ROWS, "first screen rows populated");
    out.check(
        !seed.complete && !seed.capped,
        "seed remains open for background scan",
    );
    if let Some(row) = first_rows.first() {
        out.check(
            row == &expected_big_row(0),
            "first screen row 0 matches deterministic fixture",
        );
    }

    let sampler = MemMonitor::start();
    source.hint_sequential();
    let index_start = Instant::now();
    let mut offset = seed.resume_offset;
    let mut row = seed.total_rows;
    let mut columns = seed.columns;
    let mut warnings = seed.warnings;
    // complete / capped 不进 scan_chunk 入参，循环首轮即被赋值：从 seed 取初值是死写
    let mut complete;
    let mut capped;
    let mut anchors = seed.anchors.clone();
    loop {
        let (chunk, more_anchors) = source.scan_chunk(
            seed.header.len(),
            None,
            offset,
            row,
            columns,
            warnings,
            engine::SCAN_CHUNK_BYTES,
        )?;
        offset = chunk.next_offset;
        row = chunk.total_rows;
        columns = chunk.columns;
        warnings = chunk.warnings;
        complete = chunk.complete;
        capped = chunk.capped;
        anchors.extend(more_anchors);
        source.release_scanned_prefix(offset);
        if complete || capped {
            break;
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    source.hint_normal();
    let index_ms = index_start.elapsed().as_secs_f64() * 1000.0;
    let peak_rss_mb = sampler.finish();

    index.anchors = anchors;
    index.total_rows = row;
    index.columns = columns;
    index.warnings = warnings;
    index.complete = complete;
    index.capped = capped;

    out.check(row == BIG_ROWS, format!("total rows {row} == {BIG_ROWS}"));
    out.check(columns == 11, format!("columns {columns} == 11"));
    out.check(warnings == 0, format!("warnings {warnings} == 0"));
    out.check(complete && !capped, "index completed without cap");
    let expected_anchors = (BIG_ROWS / engine::ANCHOR_STRIDE) as usize;
    out.check(
        index.anchors.len() == expected_anchors,
        format!("anchors {} == {expected_anchors}", index.anchors.len()),
    );
    out.check(
        first_screen_ms < THRESHOLD_FIRST_SCREEN_MS,
        format!("first screen {first_screen_ms:.1}ms < 200ms"),
    );
    out.check(
        index_ms <= THRESHOLD_INDEX_MS,
        format!("background index {index_ms:.1}ms <= 10000ms"),
    );
    if let Some(peak) = peak_rss_mb {
        out.check(
            peak <= THRESHOLD_PEAK_RSS_MB,
            format!("peak RSS {peak:.1}MB <= 300MB"),
        );
    } else {
        out.fail("peak RSS measurement unavailable");
    }

    let mut durations: Vec<f64> = Vec::with_capacity(200);
    let mut matched = 0usize;
    let mut state = 0x1234_5678_9ABC_DEF0u64;
    for _ in 0..200 {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        let row_idx = (state >> 16) % (BIG_ROWS - 50);
        let start = Instant::now();
        let rows = engine::get_rows(source.data(), &index, source.delimiter, row_idx, 50);
        durations.push(start.elapsed().as_secs_f64() * 1000.0);
        if rows.len() == 50
            && rows[0] == expected_big_row(row_idx)
            && rows[49] == expected_big_row(row_idx + 49)
        {
            matched += 1;
        }
    }
    durations.sort_by(|a, b| a.total_cmp(b));
    let p95 = durations[(durations.len() * 95 / 100).min(durations.len() - 1)];
    let max_jump = *durations.last().unwrap_or(&0.0);
    out.check(matched == 200, format!("random jumps matched {matched}/200"));
    out.check(
        p95 <= THRESHOLD_JUMP_P95_MS,
        format!("jump p95 {p95:.2}ms <= 50ms"),
    );
    out.check(
        max_jump <= THRESHOLD_JUMP_MAX_MS,
        format!("jump max {max_jump:.2}ms <= 100ms"),
    );
    let last_rows = engine::get_rows(
        source.data(),
        &index,
        source.delimiter,
        BIG_ROWS - 1,
        1,
    );
    out.check(
        last_rows.len() == 1 && last_rows[0] == expected_big_row(BIG_ROWS - 1),
        "last row content matches deterministic fixture",
    );

    out.metrics = json!({
        "bytes": meta.len(),
        "rows": row,
        "columns": columns,
        "firstScreenMs": round2(first_screen_ms),
        "indexMs": round2(index_ms),
        "peakRssMb": peak_rss_mb.map(round1),
        "jumpP95Ms": round2(p95),
        "jumpMaxMs": round2(max_jump),
        "anchors": index.anchors.len(),
    });
    Ok(())
}

fn run_group2(work_dir: &Path, out: &mut GroupOutcome) {
    if let Err(err) = run_group2_inner(work_dir, out) {
        out.fail(format!("unexpected error: {err}"));
    }
}

fn run_group2_inner(work_dir: &Path, out: &mut GroupOutcome) -> Result<(), String> {
    let path = work_dir.join("dirty.csv");
    let cache = work_dir.join("cache2");
    fs::create_dir_all(&cache).map_err(|e| format!("IO_ERROR: {e}"))?;
    let source = engine::prepare_source(&path, None, None, &cache, 200)?;
    let seed = engine::build_seed(source.data(), source.delimiter, None)?;
    let index = index_from_seed(&seed);
    let rows = engine::get_rows(source.data(), &index, source.delimiter, 0, 100);

    out.check(seed.total_rows == 7, format!("records {}", seed.total_rows));
    out.check(seed.warnings == 7, format!("warnings {}", seed.warnings));
    out.check(seed.columns == 6, format!("columns {}", seed.columns));
    out.check(seed.complete && !seed.capped, "dirty fixture complete");
    let cells: usize = rows.iter().map(Vec::len).sum();
    out.check(rows.len() == 7 && cells == 42, format!("padded cells {cells} == 42"));

    let expected: Vec<Vec<&str>> = vec![
        vec!["1", "line1\nline2", "a"],
        vec!["2", "said \"hi\"", "b"],
        vec!["3", "semi;tab\tcomma,here", "c"],
        vec!["4", "short"],
        vec!["5;alpha;beta"],
        vec!["6", "extra1", "x", "e5", "e6", "e7"],
        vec!["7", "unclosed quote"],
    ];
    let mut fields_match = rows.len() == expected.len();
    if fields_match {
        for (row_idx, expected_row) in expected.iter().enumerate() {
            let actual = &rows[row_idx];
            if actual.len() != seed.columns {
                fields_match = false;
                break;
            }
            for (col, value) in expected_row.iter().enumerate() {
                if actual.get(col).map(String::as_str) != Some(*value) {
                    fields_match = false;
                    break;
                }
            }
            for value in actual.iter().skip(expected_row.len()) {
                if !value.is_empty() {
                    fields_match = false;
                    break;
                }
            }
        }
    }
    out.check(fields_match, "dirty rows preserve fields and wide row columns");

    let dest = work_dir.join("out").join("dirty_roundtrip.csv");
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("IO_ERROR: {e}"))?;
    }
    let exported = engine::export_csv(
        source.data(),
        source.delimiter,
        &dest,
        b',',
        true,
        None,
        false,
    )?;
    out.check(exported.rows == 7, format!("exported rows {}", exported.rows));
    let bytes = fs::read(&dest).map_err(|e| format!("IO_ERROR: {e}"))?;
    let mut offset = 0usize;
    let mut parsed: Vec<Vec<String>> = Vec::new();
    while offset < bytes.len() {
        let Some((fields, next)) = engine::parse_record(&bytes, offset, b',') else {
            break;
        };
        if next <= offset {
            break;
        }
        offset = next;
        parsed.push(fields);
    }
    out.check(parsed.len() == 8, format!("exported records {}", parsed.len()));
    out.check(
        parsed.first() == Some(&seed.header),
        "exported header matches source",
    );
    let roundtrip_ok = parsed.len() == 8
        && expected.iter().enumerate().all(|(row_idx, expected_row)| {
            parsed[row_idx + 1]
                .iter()
                .map(String::as_str)
                .eq(expected_row.iter().copied())
        });
    out.check(roundtrip_ok, "exported CSV round-trips all dirty records");
    let text = String::from_utf8_lossy(&bytes);
    out.check(
        text.contains("\"line1\nline2\""),
        "quoted embedded newline preserved in export",
    );
    out.check(
        text.contains("\"said \"\"hi\"\"\""),
        "quotes doubled per RFC4180 in export",
    );
    out.metrics = json!({
        "records": seed.total_rows,
        "paddedCells": cells,
        "warnings": seed.warnings,
        "columns": seed.columns,
        "exportBytes": bytes.len(),
    });
    Ok(())
}

struct EncCase {
    file: &'static str,
    expected: String,
    long: bool,
    forced: &'static str,
    require_auto: bool,
    expect_auto_encoding: Option<&'static str>,
}

fn run_group3(work_dir: &Path, out: &mut GroupOutcome) {
    if let Err(err) = run_group3_inner(work_dir, out) {
        out.fail(format!("unexpected error: {err}"));
    }
}

fn run_group3_inner(work_dir: &Path, out: &mut GroupOutcome) -> Result<(), String> {
    let cache = work_dir.join("cache3");
    let _ = fs::remove_dir_all(&cache);
    fs::create_dir_all(&cache).map_err(|e| format!("IO_ERROR: {e}"))?;

    let utf8_short = build_utf8_text(false);
    let utf8_long = build_utf8_text(true);
    let gbk_short = build_gbk_text(false);
    let gbk_long = build_gbk_text(true);
    let cases = vec![
        EncCase {
            file: "utf8_bom_short.csv",
            expected: utf8_short.clone(),
            long: false,
            forced: "utf-8",
            require_auto: true,
            expect_auto_encoding: Some("UTF-8"),
        },
        EncCase {
            file: "utf8_bom_long.csv",
            expected: utf8_long.clone(),
            long: true,
            forced: "utf-8",
            require_auto: true,
            expect_auto_encoding: Some("UTF-8"),
        },
        EncCase {
            file: "gbk_short.csv",
            expected: gbk_short.clone(),
            long: false,
            forced: "gbk",
            require_auto: false,
            expect_auto_encoding: None,
        },
        EncCase {
            file: "gbk_long.csv",
            expected: gbk_long.clone(),
            long: true,
            forced: "gbk",
            require_auto: true,
            expect_auto_encoding: None,
        },
        EncCase {
            file: "utf16le_short.csv",
            expected: utf8_short,
            long: false,
            forced: "utf-16le",
            require_auto: true,
            expect_auto_encoding: Some("UTF-16LE"),
        },
        EncCase {
            file: "utf16le_long.csv",
            expected: utf8_long,
            long: true,
            forced: "utf-16le",
            require_auto: true,
            expect_auto_encoding: Some("UTF-16LE"),
        },
    ];

    let mut job = 300u64;
    let mut case_metrics: Vec<Value> = Vec::new();
    for case in &cases {
        let path = work_dir.join(case.file);
        job += 1;
        let auto_source = engine::prepare_source(&path, None, None, &cache, job)?;
        let auto_encoding = auto_source.encoding.clone();
        let auto_correct = auto_source.data() == case.expected.as_bytes();
        let bom_clean = !auto_source.data().starts_with(&[0xEF, 0xBB, 0xBF]);
        if let Some(expected_encoding) = case.expect_auto_encoding {
            out.check(
                auto_encoding == expected_encoding,
                format!("{} auto encoding {auto_encoding} == {expected_encoding}", case.file),
            );
        }
        out.check(
            bom_clean,
            format!("{} no UTF-8 BOM bytes in content", case.file),
        );
        if case.require_auto {
            out.check(
                auto_correct,
                format!("{} auto decode matches expected", case.file),
            );
        }
        drop(auto_source);
        out.check(
            cache_entry_count(&cache) == 0,
            format!("{} auto temp cache cleaned", case.file),
        );

        job += 1;
        let forced_source =
            engine::prepare_source(&path, Some(case.forced), None, &cache, job)?;
        let forced_correct = forced_source.data() == case.expected.as_bytes();
        let forced_bom_clean = !forced_source.data().starts_with(&[0xEF, 0xBB, 0xBF]);
        out.check(
            forced_correct,
            format!("{} forced {} decode matches expected", case.file, case.forced),
        );
        out.check(
            forced_bom_clean,
            format!("{} forced decode has no BOM bytes", case.file),
        );
        drop(forced_source);
        out.check(
            cache_entry_count(&cache) == 0,
            format!("{} forced temp cache cleaned", case.file),
        );
        case_metrics.push(json!({
            "file": case.file,
            "long": case.long,
            "bytes": fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
            "autoEncoding": auto_encoding,
            "autoCorrect": auto_correct,
            "forcedEncoding": case.forced,
            "forcedCorrect": forced_correct,
        }));
    }
    out.check(
        cache_entry_count(&cache) == 0,
        "encoding cache empty after all cases",
    );
    out.metrics = json!({ "cases": case_metrics });
    Ok(())
}

fn read_sheet_range(path: &Path) -> Result<calamine::Range<Data>, String> {
    let mut workbook =
        calamine::open_workbook_auto(path).map_err(|e| format!("XLSX_VERIFY_FAILED: {e}"))?;
    workbook
        .worksheet_range_at(0)
        .ok_or_else(|| "XLSX_VERIFY_FAILED: missing worksheet".to_string())?
        .map_err(|e| format!("XLSX_VERIFY_FAILED: {e}"))
}

fn cell_data(range: &calamine::Range<Data>, row: usize, col: usize) -> Option<&Data> {
    let (start_row, start_col) = range.start()?;
    let start_row = start_row as usize;
    let start_col = start_col as usize;
    if row < start_row || col < start_col {
        return None;
    }
    let (height, width) = range.get_size();    let rel_row = row - start_row;
    let rel_col = col - start_col;
    if rel_row >= height || rel_col >= width {
        return None;
    }
    range.get((rel_row, rel_col))
}

fn cell_str(range: &calamine::Range<Data>, row: usize, col: usize) -> Option<&str> {
    match cell_data(range, row, col) {
        Some(Data::String(value)) => Some(value.as_str()),
        _ => None,
    }
}

fn cell_num(range: &calamine::Range<Data>, row: usize, col: usize) -> Option<f64> {
    match cell_data(range, row, col) {
        Some(Data::Float(value)) => Some(*value),
        Some(Data::Int(value)) => Some(*value as f64),
        _ => None,
    }
}

fn run_group4(work_dir: &Path, out: &mut GroupOutcome) {
    if let Err(err) = run_group4_inner(work_dir, out) {
        out.fail(format!("unexpected error: {err}"));
    }
}

fn run_group4_inner(work_dir: &Path, out: &mut GroupOutcome) -> Result<(), String> {
    let path = work_dir.join("protect.csv");
    let cache = work_dir.join("cache4");
    fs::create_dir_all(&cache).map_err(|e| format!("IO_ERROR: {e}"))?;
    let source = engine::prepare_source(&path, None, None, &cache, 400)?;
    let out_dir = work_dir.join("out");
    fs::create_dir_all(&out_dir).map_err(|e| format!("IO_ERROR: {e}"))?;

    let plan = engine::plan_xlsx(source.data(), source.delimiter, &[], 1_000)?;
    out.check(plan.columns.len() == 9, format!("plan columns {}", plan.columns.len()));
    out.check(
        plan.protected_columns == vec![0, 1, 2, 4, 6, 7],
        format!("auto protected columns {:?}", plan.protected_columns),
    );
    out.check(
        plan.columns[3].kind == "number" && !plan.columns[3].protected,
        "amount column stays numeric",
    );
    out.check(
        plan.columns[5].kind == "text" && !plan.columns[5].protected,
        "plain text column not force-protected",
    );
    out.check(
        plan.columns[6].protected && plan.columns[6].kind == "text",
        "mixed scientific/date column protected",
    );
    out.check(
        plan.columns[7].protected
            && plan.columns[7].reasons.iter().any(|reason| reason == "LONG_DIGITS"),
        "16-digit column protected as LONG_DIGITS",
    );
    out.check(
        plan.columns[1].precision_risk && plan.columns[7].precision_risk,
        ">15 digit precision risk reported",
    );
    out.check(
        !plan.columns[0].precision_risk,
        "leading-zero postcode not flagged as precision risk",
    );
    out.check(
        plan.max_data_rows == engine::XLSX_MAX_DATA_ROWS,
        "max data rows matches Excel limit",
    );

    let auto_dest = out_dir.join("protect_auto.xlsx");
    let auto_export = engine::export_xlsx(
        source.data(),
        source.delimiter,
        &auto_dest,
        true,
        None,
        &[],
        None,
    )?;
    out.check(auto_export.rows == 2, format!("auto export rows {}", auto_export.rows));
    let range = read_sheet_range(&auto_dest)?;
    let protect_cases = [
        (1usize, 0usize, "001234"),
        (1, 1, "110105194912310021"),
        (1, 2, "12345678901234567890"),
        (1, 4, "2025-01-02"),
        (1, 6, "1E5"),
        (1, 7, "1234567890123456"),
        (2, 0, "00123"),
        (2, 1, "110105194912310022"),
        (2, 2, "12345678901234567891"),
        (2, 4, "2025-02-03"),
        (2, 6, "0012-03"),
        (2, 7, "1234567890123457"),
    ];
    let mut literal_ok = true;
    for (row, col, expected) in protect_cases {
        if cell_str(&range, row, col) != Some(expected) {
            literal_ok = false;
        }
    }
    out.check(literal_ok, "protected XLSX cells read back as exact strings");
    let amount_ok = cell_num(&range, 1, 3)
        .map(|value| (value - 1234.50).abs() < 1e-6)
        .unwrap_or(false)
        && cell_num(&range, 2, 3)
            .map(|value| (value - 89.99).abs() < 1e-6)
            .unwrap_or(false);
    out.check(amount_ok, "numeric amount stays calculable number");
    out.check(
        cell_str(&range, 1, 5) == Some("hello") && cell_str(&range, 1, 8) == Some("abc"),
        "plain text columns remain unchanged",
    );

    let overrides = vec![
        ColumnOverride {
            column: 0,
            kind: ColumnType::Number,
        },
        ColumnOverride {
            column: 3,
            kind: ColumnType::Text,
        },
        ColumnOverride {
            column: 4,
            kind: ColumnType::Date,
        },
    ];
    let override_plan = engine::plan_xlsx(source.data(), source.delimiter, &overrides, 1_000)?;
    out.check(
        override_plan.protected_columns == vec![1, 2, 3, 6, 7],
        format!(
            "override protected columns {:?}",
            override_plan.protected_columns
        ),
    );
    out.check(
        override_plan.columns[0].kind == "number" && !override_plan.columns[0].protected,
        "postcode override -> number",
    );
    out.check(
        override_plan.columns[3].kind == "text" && override_plan.columns[3].protected,
        "amount override -> text",
    );
    out.check(
        override_plan.columns[4].kind == "date" && !override_plan.columns[4].protected,
        "joined override -> date",
    );

    let override_dest = out_dir.join("protect_override.xlsx");
    let override_export = engine::export_xlsx(
        source.data(),
        source.delimiter,
        &override_dest,
        true,
        None,
        &overrides,
        None,
    )?;
    out.check(
        override_export.rows == 2,
        format!("override export rows {}", override_export.rows),
    );
    let override_range = read_sheet_range(&override_dest)?;
    out.check(
        cell_num(&override_range, 1, 0) == Some(1234.0)
            && cell_num(&override_range, 2, 0) == Some(123.0),
        "postcode override written as numbers",
    );
    out.check(
        cell_str(&override_range, 1, 3) == Some("1234.50")
            && cell_str(&override_range, 2, 3) == Some("89.99"),
        "amount override written as text literals",
    );
    out.check(
        !matches!(cell_data(&override_range, 1, 4), Some(Data::String(_))),
        "joined override written as date value",
    );

    out.metrics = json!({
        "autoProtectedColumns": [0, 1, 2, 4, 6, 7],
        "overrideProtectedColumns": [1, 2, 3, 6, 7],
        "precisionRisk": true,
        "realExcelVerification": "pending_windows_manual",
    });
    Ok(())
}

fn run_group5(work_dir: &Path, out: &mut GroupOutcome) {
    if let Err(err) = run_group5_inner(work_dir, out) {
        out.fail(format!("unexpected error: {err}"));
    }
}

fn build_wide_csv(columns: usize) -> String {
    let mut text = String::new();
    for col in 0..columns {
        if col > 0 {
            text.push(',');
        }
        write!(&mut text, "c{col}").unwrap();
    }
    text.push('\n');
    for row in 0..2 {
        for col in 0..columns {
            if col > 0 {
                text.push(',');
            }
            write!(&mut text, "r{row}c{col}").unwrap();
        }
        text.push('\n');
    }
    text
}

fn run_group5_inner(work_dir: &Path, out: &mut GroupOutcome) -> Result<(), String> {
    let extreme = work_dir.join("extreme");
    let _ = fs::remove_dir_all(&extreme);
    fs::create_dir_all(&extreme).map_err(|e| format!("IO_ERROR: {e}"))?;
    let cache = work_dir.join("cache5");
    let _ = fs::remove_dir_all(&cache);
    fs::create_dir_all(&cache).map_err(|e| format!("IO_ERROR: {e}"))?;
    let out_dir = work_dir.join("out");
    fs::create_dir_all(&out_dir).map_err(|e| format!("IO_ERROR: {e}"))?;

    let mut job = 500u64;

    // 0 字节
    let empty_path = extreme.join("empty.csv");
    fs::write(&empty_path, b"").map_err(|e| format!("IO_ERROR: {e}"))?;
    job += 1;
    let empty_err = engine::prepare_source(&empty_path, None, None, &cache, job).err();
    out.check(
        empty_err.as_deref() == Some("EMPTY_FILE"),
        format!("0-byte file -> {empty_err:?}"),
    );

    // 仅表头
    let header_path = extreme.join("header_only.csv");
    fs::write(&header_path, b"id,name\n").map_err(|e| format!("IO_ERROR: {e}"))?;
    job += 1;
    let header_source = engine::prepare_source(&header_path, None, None, &cache, job)?;
    let header_seed =
        engine::build_seed(header_source.data(), header_source.delimiter, None)?;
    let header_index = index_from_seed(&header_seed);
    out.check(
        header_seed.complete
            && !header_seed.capped
            && header_seed.total_rows == 0
            && header_seed.columns == 2,
        "header-only seed complete with zero data rows",
    );
    out.check(
        engine::get_rows(
            header_source.data(),
            &header_index,
            header_source.delimiter,
            0,
            10,
        )
        .is_empty(),
        "header-only rows empty",
    );
    let header_csv = out_dir.join("header_only.csv");
    let header_csv_result = engine::export_csv(
        header_source.data(),
        header_source.delimiter,
        &header_csv,
        b',',
        true,
        None,
        false,
    )?;
    out.check(header_csv_result.rows == 0, "header-only CSV export zero data rows");
    let header_xlsx = out_dir.join("header_only.xlsx");
    let header_xlsx_result = engine::export_xlsx(
        header_source.data(),
        header_source.delimiter,
        &header_xlsx,
        true,
        None,
        &[],
        None,
    )?;
    out.check(
        header_xlsx_result.rows == 0 && header_xlsx_result.files.len() == 1,
        "header-only XLSX export zero data rows",
    );
    let header_range = read_sheet_range(&header_xlsx)?;
    out.check(
        cell_str(&header_range, 0, 0) == Some("id")
            && cell_str(&header_range, 0, 1) == Some("name"),
        "header-only XLSX preserves header",
    );
    drop(header_source);

    // 10MB 单行
    let payload_len = 10 * 1024 * 1024;
    let mut line_content = String::with_capacity(payload_len + 32);
    line_content.push_str("id,payload\n1,");
    line_content.push_str(&"x".repeat(payload_len));
    line_content.push('\n');
    let line_path = extreme.join("single_line_10mb.csv");
    fs::write(&line_path, line_content.as_bytes()).map_err(|e| format!("IO_ERROR: {e}"))?;
    job += 1;
    let line_start = Instant::now();
    let line_source = engine::prepare_source(&line_path, None, None, &cache, job)?;
    let line_seed = engine::build_seed(line_source.data(), line_source.delimiter, None)?;
    let line_index = index_from_seed(&line_seed);
    let line_rows = engine::get_rows(
        line_source.data(),
        &line_index,
        line_source.delimiter,
        0,
        10,
    );
    let line_ms = line_start.elapsed().as_secs_f64() * 1000.0;
    out.check(
        line_ms <= THRESHOLD_SINGLE_LINE_MS,
        format!("10MB single line interactive {line_ms:.1}ms <= 2000ms"),
    );
    out.check(
        line_seed.total_rows == 1
            && line_seed.columns == 2
            && line_rows.len() == 1
            && line_rows[0].get(1).map(String::len) == Some(payload_len),
        "10MB single line parsed completely",
    );
    let line_csv = out_dir.join("single_line_10mb.csv");
    let line_csv_result = engine::export_csv(
        line_source.data(),
        line_source.delimiter,
        &line_csv,
        b',',
        true,
        None,
        false,
    )?;
    out.check(line_csv_result.rows == 1, "10MB single line CSV export rows");
    let line_csv_bytes = fs::read(&line_csv).map_err(|e| format!("IO_ERROR: {e}"))?;
    out.check(
        line_csv_bytes == line_content.as_bytes(),
        "10MB cell CSV export preserves complete content",
    );
    let line_xlsx = out_dir.join("single_line_10mb.xlsx");
    let line_xlsx_err = engine::export_xlsx(
        line_source.data(),
        line_source.delimiter,
        &line_xlsx,
        true,
        None,
        &[],
        None,
    )
    .err();
    out.check(
        line_xlsx_err
            .as_deref()
            .map(|err| err.starts_with("XLSX_WRITE_ERROR"))
            .unwrap_or(false),
        format!("10MB single cell XLSX rejects gracefully ({line_xlsx_err:?})"),
    );
    out.check(!line_xlsx.exists(), "10MB XLSX failure leaves no target file");
    let leftover_tmp = fs::read_dir(&out_dir)
        .map(|entries| {
            entries
                .filter_map(|entry| entry.ok())
                .filter_map(|entry| entry.file_name().into_string().ok())
                .filter(|name| name.starts_with(".single_line_10mb.xlsx.rocktier-tmp-"))
                .count()
        })
        .unwrap_or(0);
    out.check(leftover_tmp == 0, "10MB XLSX failure cleans temp files");
    drop(line_source);

    // 1,050 列 + 超 16,384 列
    let wide_columns = 1_050usize;
    let wide_text = build_wide_csv(wide_columns);
    let wide_path = extreme.join("wide_1050.csv");
    fs::write(&wide_path, wide_text.as_bytes()).map_err(|e| format!("IO_ERROR: {e}"))?;
    job += 1;
    let wide_source = engine::prepare_source(&wide_path, None, None, &cache, job)?;
    let wide_seed = engine::build_seed(wide_source.data(), wide_source.delimiter, None)?;
    let wide_index = index_from_seed(&wide_seed);
    let wide_rows = engine::get_rows(
        wide_source.data(),
        &wide_index,
        wide_source.delimiter,
        0,
        5,
    );
    out.check(
        wide_seed.header.len() == wide_columns
            && wide_seed.columns == wide_columns
            && wide_seed.total_rows == 2,
        format!("{wide_columns} columns seeded"),
    );
    out.check(
        wide_rows.len() == 2
            && wide_rows[0].len() == wide_columns
            && wide_rows[0][wide_columns - 1] == format!("r0c{}", wide_columns - 1),
        "wide row keeps last column",
    );    let wide_xlsx = out_dir.join("wide_1050.xlsx");
    let wide_export = engine::export_xlsx(
        wide_source.data(),
        wide_source.delimiter,
        &wide_xlsx,
        true,
        None,
        &[],
        None,
    )?;
    out.check(
        wide_export.rows == 2,
        format!("wide XLSX rows {}", wide_export.rows),
    );
    let wide_range = read_sheet_range(&wide_xlsx)?;
    let (wide_height, wide_width) = wide_range.get_size();
    let wide_last_header = format!("c{}", wide_columns - 1);
    out.check(
        wide_width == wide_columns
            && wide_height == 3
            && cell_str(&wide_range, 0, wide_columns - 1) == Some(wide_last_header.as_str()),
        "wide XLSX readback keeps all columns",
    );
    drop(wide_source);

    let too_wide_columns = 16_385usize;
    let too_wide_text = build_wide_csv(too_wide_columns);
    let too_wide_path = extreme.join("too_wide_16385.csv");
    fs::write(&too_wide_path, too_wide_text.as_bytes()).map_err(|e| format!("IO_ERROR: {e}"))?;
    job += 1;
    let too_wide_source = engine::prepare_source(&too_wide_path, None, None, &cache, job)?;
    let too_wide_err = engine::export_xlsx(
        too_wide_source.data(),
        too_wide_source.delimiter,
        &out_dir.join("too_wide.xlsx"),
        true,
        None,
        &[],
        None,
    )
    .err();
    out.check(
        too_wide_err.as_deref() == Some("TOO_MANY_COLUMNS"),
        format!("16385 columns -> {too_wide_err:?}"),
    );
    drop(too_wide_source);

    // 损坏 xlsx
    let corrupt_path = extreme.join("corrupt.xlsx");
    fs::write(&corrupt_path, b"PK\x03\x04not-a-valid-xlsx")
        .map_err(|e| format!("IO_ERROR: {e}"))?;
    let corrupt_blocked = engine::blocked_format(&corrupt_path);
    let corrupt_calamine = calamine::open_workbook_auto(&corrupt_path);
    out.check(
        corrupt_blocked && corrupt_calamine.is_err(),
        "corrupt xlsx blocked before parse and rejected by reader without panic",
    );

    // 无权限目标目录（跨平台：父路径是文件；Unix 另测只读目录）
    let blocking = extreme.join("not_a_dir");
    fs::write(&blocking, b"x").map_err(|e| format!("IO_ERROR: {e}"))?;
    let tiny_csv = b"id,name\n1,ok\n";
    let bad_xlsx = blocking.join("out.xlsx");
    let bad_xlsx_err =
        engine::export_xlsx(tiny_csv, b',', &bad_xlsx, true, None, &[], None).err();
    out.check(
        bad_xlsx_err
            .as_deref()
            .map(|err| err.starts_with("XLSX_WRITE_ERROR") || err.starts_with("IO_ERROR"))
            .unwrap_or(false),
        format!("invalid target parent xlsx -> {bad_xlsx_err:?}"),
    );
    let bad_csv = blocking.join("out.csv");
    let bad_csv_err = engine::export_csv(tiny_csv, b',', &bad_csv, b',', true, None, false).err();
    out.check(
        bad_csv_err
            .as_deref()
            .map(|err| err.starts_with("IO_ERROR"))
            .unwrap_or(false),
        format!("invalid target parent csv -> {bad_csv_err:?}"),
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let readonly = extreme.join("readonly");
        fs::create_dir_all(&readonly).map_err(|e| format!("IO_ERROR: {e}"))?;
        fs::set_permissions(&readonly, fs::Permissions::from_mode(0o555))
            .map_err(|e| format!("IO_ERROR: {e}"))?;
        let ro_xlsx_err = engine::export_xlsx(
            tiny_csv,
            b',',
            &readonly.join("out.xlsx"),
            true,
            None,
            &[],
            None,
        )
        .err();
        out.check(
            ro_xlsx_err
                .as_deref()
                .map(|err| err.starts_with("XLSX_WRITE_ERROR") || err.starts_with("IO_ERROR"))
                .unwrap_or(false),
            format!("read-only dir xlsx -> {ro_xlsx_err:?}"),
        );
        let ro_csv_err = engine::export_csv(
            tiny_csv,
            b',',
            &readonly.join("out.csv"),
            b',',
            true,
            None,
            false,
        )
        .err();
        out.check(
            ro_csv_err
                .as_deref()
                .map(|err| err.starts_with("IO_ERROR"))
                .unwrap_or(false),
            format!("read-only dir csv -> {ro_csv_err:?}"),
        );
        let _ = fs::set_permissions(&readonly, fs::Permissions::from_mode(0o755));
    }

    out.metrics = json!({
        "tenMbInteractiveMs": round1(line_ms),
        "wideColumns": wide_columns,
        "tooWideColumns": too_wide_columns,
        "corruptXlsxBlocked": corrupt_blocked,
        "unwritableTargetRejected": bad_xlsx_err.is_some() && bad_csv_err.is_some(),
    });
    Ok(())
}

fn cli_run(options: &Options) -> i32 {
    match run_benchmark(options) {
        Ok(passed) => {
            if passed {
                0
            } else {
                1
            }
        }
        Err(err) => {
            eprintln!("run failed: {err}");
            1
        }
    }
}

fn run_benchmark(options: &Options) -> Result<bool, String> {
    let work_dir = &options.work_dir;
    let fixtures = fs::read_to_string(work_dir.join("fixtures.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .unwrap_or_else(|| json!({}));

    let mut groups: Vec<Value> = Vec::new();

    let mut g1 = GroupOutcome::new(1, "huge_csv_1gb_10m");
    run_group1(work_dir, &mut g1);
    groups.push(g1.finish());

    let mut g2 = GroupOutcome::new(2, "dirty_csv");
    run_group2(work_dir, &mut g2);
    groups.push(g2.finish());

    let mut g3 = GroupOutcome::new(3, "mixed_encodings");
    run_group3(work_dir, &mut g3);
    groups.push(g3.finish());

    let mut g4 = GroupOutcome::new(4, "xlsx_data_protection");
    run_group4(work_dir, &mut g4);
    groups.push(g4.finish());

    let mut g5 = GroupOutcome::new(5, "extreme_boundaries");
    run_group5(work_dir, &mut g5);
    groups.push(g5.finish());

    let mut failures: Vec<String> = Vec::new();
    for group in &groups {
        let id = group.get("id").and_then(Value::as_u64).unwrap_or(0);
        let name = group.get("name").and_then(Value::as_str).unwrap_or("unknown");
        if let Some(items) = group.get("failures").and_then(Value::as_array) {
            for item in items {
                if let Some(text) = item.as_str() {
                    failures.push(format!("group {id} ({name}): {text}"));
                }
            }
        }
    }
    let passed = failures.is_empty();
    let report = json!({
        "schema": 1,
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "generatedUnix": SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
        "fixtures": fixtures,
        "thresholds": {
            "firstScreenMs": THRESHOLD_FIRST_SCREEN_MS,
            "indexMs": THRESHOLD_INDEX_MS,
            "peakRssMb": THRESHOLD_PEAK_RSS_MB,
            "jumpP95Ms": THRESHOLD_JUMP_P95_MS,
            "jumpMaxMs": THRESHOLD_JUMP_MAX_MS,
            "singleLineMs": THRESHOLD_SINGLE_LINE_MS,
        },
        "groups": groups,
        "manualGates": [
            "Group 4 real Microsoft Excel open verification on Windows (PRD §7.12)"
        ],
        "passed": passed,
        "failures": failures,
    });
    let text = serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?;
    if let Some(report_path) = &options.report {
        if let Some(parent) = report_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|e| format!("IO_ERROR: {e}"))?;
            }
        }
        fs::write(report_path, &text).map_err(|e| format!("IO_ERROR: {e}"))?;
    }
    println!("{text}");
    Ok(passed)
}
