//! Rocktier Table Tauri 壳层：会话管理、后台索引、命令与菜单、授权接线。
//! 纯解析/索引/导出逻辑在 `engine.rs`，授权验签在 `license.rs`。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

pub mod engine;
pub mod license;
pub mod normalize;
pub use rocktier_core::trial;

/// 与 `tauri.conf.json` 的 `identifier` 逐字一致；试用副存储按它分命名空间。
pub const APP_KEY: &str = "Rocktier.RocktierTable";

/* ── 授权：试用与回执 ─────────────────────────────────────────────── */

static LICENSE_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub fn init_license_dir(dir: PathBuf) {
    let _ = LICENSE_DIR.set(dir);
}

static APP_HANDLE: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

pub fn init_app_handle(app: tauri::AppHandle) {
    let _ = APP_HANDLE.set(app);
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn current_license() -> crate::license::Status {
    let Some(dir) = LICENSE_DIR.get() else {
        return crate::license::Status::Trialing { days_left: crate::license::trial_days() };
    };
    // MAS：内购解锁优先于试用计时。缓存由 setup 预热、购买/恢复后刷新。
    if crate::license::channel() == "mas" && crate::license::mas_unlocked() {
        return crate::license::Status::Licensed { product: "MAS".to_string() };
    }
    let now = now_secs();
    let started = crate::trial::ensure_started(
        dir,
        crate::APP_KEY,
        now,
        &crate::trial::machine_fingerprint(),
    );
    // MAS 不读回执：该渠道的授权只来自 StoreKit。
    let receipt = if crate::license::channel() == "mas" {
        None
    } else {
        crate::license::read_valid_receipt(dir, crate::license::PUBLIC_KEY_B64)
            .filter(crate::license::accepts)
    };
    crate::license::status_from(Some(started), receipt.as_ref(), now)
}

/// 是否解锁 Pro（全量索引/导出）。预览与预览导出始终免费。
fn full_access() -> bool {
    current_license().allows_write(crate::license::enforced())
}

/// 全量导出闸门：失败时发 `license-expired` 并返回固定错误码。
fn ensure_pro_allowed() -> Result<(), String> {
    if full_access() {
        return Ok(());
    }
    if let Some(app) = APP_HANDLE.get() {
        let _ = app.emit("license-expired", ());
    }
    rocktier_core::diagnostics::record_error("LICENSE_EXPIRED", "table export blocked by licence gate");
    Err("LICENSE_EXPIRED".to_string())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseInfo {
    pub status: String,
    pub days_left: i64,
    pub product: Option<String>,
    pub txn: Option<String>,
    pub enforcing: bool,
    pub channel: String,
    pub activation_configured: bool,
}

fn receipt_txn() -> Option<String> {
    if crate::license::channel() == "mas" {
        return None;
    }
    let dir = LICENSE_DIR.get()?;
    crate::license::read_valid_receipt(dir, crate::license::PUBLIC_KEY_B64).map(|r| r.txn)
}

fn license_info() -> LicenseInfo {
    let status = current_license();
    let txn = receipt_txn();
    LicenseInfo {
        status: status.as_str().to_string(),
        days_left: match &status {
            crate::license::Status::Trialing { days_left } => *days_left,
            _ => 0,
        },
        product: match &status {
            crate::license::Status::Licensed { product } => Some(product.clone()),
            _ => None,
        },
        txn,
        enforcing: crate::license::enforced(),
        channel: crate::license::channel().to_string(),
        activation_configured: !crate::license::PUBLIC_KEY_B64.trim().is_empty(),
    }
}

/// `#[tauri::command]` 命令一律不加 `pub`（避免宏提升到 crate 根与本地定义撞名 E0255）。
#[tauri::command]
async fn mas_purchase() -> Result<LicenseInfo, String> {
    let pid = crate::license::MAS_PRODUCT_ID;
    let outcome = tauri::async_runtime::spawn_blocking(move || rocktier_storekit::purchase(pid))
        .await
        .map_err(|e| e.to_string())??;
    match outcome {
        rocktier_storekit::PurchaseOutcome::Purchased => {
            let pid = crate::license::MAS_PRODUCT_ID;
            let _ = tauri::async_runtime::spawn_blocking(move || rocktier_storekit::refresh(pid)).await;
            Ok(license_info())
        }
        rocktier_storekit::PurchaseOutcome::Cancelled => Err("PURCHASE_CANCELLED".to_string()),
        rocktier_storekit::PurchaseOutcome::Pending => Err("PURCHASE_PENDING".to_string()),
    }
}

#[tauri::command]
async fn mas_restore() -> Result<LicenseInfo, String> {
    tauri::async_runtime::spawn_blocking(rocktier_storekit::restore)
        .await
        .map_err(|e| e.to_string())??;
    let pid = crate::license::MAS_PRODUCT_ID;
    let _ = tauri::async_runtime::spawn_blocking(move || rocktier_storekit::refresh(pid)).await;
    Ok(license_info())
}

#[tauri::command]
async fn license_status() -> Result<LicenseInfo, String> {
    Ok(license_info())
}

#[tauri::command]
fn report_machine_fingerprint() -> String {
    crate::trial::machine_fingerprint()
}

#[tauri::command]
async fn store_receipt(signed: String) -> Result<LicenseInfo, String> {
    let dir = LICENSE_DIR
        .get()
        .ok_or_else(|| "no app data directory".to_string())?;
    let trimmed = signed.trim();
    let receipt = crate::license::verify_receipt(trimmed, crate::license::PUBLIC_KEY_B64)?;
    if !crate::license::accepts(&receipt) {
        return Err("LICENSE_WRONG_PRODUCT".to_string());
    }
    crate::license::save_receipt(dir, trimmed)?;
    Ok(license_info())
}

#[tauri::command]
fn clear_receipt() -> Result<(), String> {
    let dir = LICENSE_DIR
        .get()
        .ok_or_else(|| "no app data directory".to_string())?;
    let p = dir.join("receipt.txt");
    if p.exists() {
        std::fs::remove_file(&p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/* ── 会话与索引 ───────────────────────────────────────────────────── */

struct ViewCache {
    ids: Option<Vec<u64>>,
}

struct Session {
    job: u64,
    origin: Option<PathBuf>,
    name: String,
    is_sample: bool,
    source: engine::Source,
    /// 父会话的 XLSX 列模式（导出/拆表时继承，防止单行分表把已被整列锁文本的值退回数值）。
    layout_modes: Option<Vec<engine::ColumnType>>,
    index: RwLock<engine::IndexState>,
    scan_cancel: AtomicBool,
    search_cancel: AtomicBool,
    search_gen: AtomicU64,
    profile_cancel: AtomicBool,
    profile_gen: AtomicU64,
    scanned_offset: AtomicU64,
    sheets: Vec<String>,
    active_sheet: String,
    header_row: AtomicU64,
    view: RwLock<Option<ViewCache>>,
    view_cancel: AtomicBool,
    view_gen: AtomicU64,
    diff_cancel: AtomicBool,
    diff_gen: AtomicU64,
}

struct AppState {
    session: Mutex<Option<Arc<Session>>>,
    next_job: AtomicU64,
    cache_dir: PathBuf,
    /// 最近一次 Diff 的完整报告留在 Rust 侧，前端只取概览与分页明细，导出也不再回传 JSON。
    diff: Mutex<Option<engine::DiffReport>>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionInfo {
    job: u64,
    name: String,
    path: Option<String>,
    is_sample: bool,
    size: u64,
    encoding: String,
    delimiter: String,
    columns: usize,
    header: Vec<String>,
    total_rows: u64,
    complete: bool,
    capped: bool,
    warnings: u64,
    full_access: bool,
    preview_limit: u64,
    sheets: Vec<String>,
    active_sheet: String,
    header_row: u64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RowsPage {
    start: u64,
    rows: Vec<Vec<String>>,
    row_ids: Vec<u64>,
    total_rows: u64,
    columns: usize,
    complete: bool,
    capped: bool,
}

#[derive(serde::Serialize)]
struct OpenResult {
    info: SessionInfo,
    rows: RowsPage,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct IndexProgress {
    job: u64,
    indexed_bytes: u64,
    total_bytes: u64,
    percent: u32,
    total_rows: u64,
    columns: usize,
    warnings: u64,
    complete: bool,
    capped: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchResult {
    hits: Vec<engine::SearchHit>,
    cancelled: bool,
    scanned_rows: u64,
    complete: bool,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProfileProgress {
    job: u64,
    column: usize,
    scanned_rows: u64,
}

fn delimiter_from_str(s: &str) -> Result<u8, String> {
    match s {
        "," => Ok(b','),
        "\t" => Ok(b'\t'),
        ";" => Ok(b';'),
        "|" => Ok(b'|'),
        _ => Err("INVALID_DELIMITER".to_string()),
    }
}

fn parse_delimiter_opt(d: Option<&str>) -> Result<Option<u8>, String> {
    match d {
        None => Ok(None),
        Some(s) => delimiter_from_str(s).map(Some),
    }
}

fn delimiter_str(b: u8) -> String {
    (b as char).to_string()
}

fn current_session(state: &AppState) -> Result<Arc<Session>, String> {
    state
        .session
        .lock()
        .map_err(|_| "NO_SESSION".to_string())?
        .clone()
        .ok_or_else(|| "NO_SESSION".to_string())
}

fn session_info(session: &Session) -> SessionInfo {
    let idx = session.index.read().unwrap_or_else(|e| e.into_inner());
    SessionInfo {
        job: session.job,
        name: session.name.clone(),
        path: session.origin.as_ref().map(|p| p.to_string_lossy().into_owned()),
        is_sample: session.is_sample,
        size: session.source.size,
        encoding: session.source.encoding.clone(),
        delimiter: delimiter_str(session.source.delimiter),
        columns: idx.columns,
        header: idx.header.clone(),
        total_rows: idx.total_rows,
        complete: idx.complete,
        capped: idx.capped,
        warnings: idx.warnings,
        full_access: full_access(),
        preview_limit: engine::FREE_ROW_LIMIT,
        sheets: session.sheets.clone(),
        active_sheet: session.active_sheet.clone(),
        header_row: session.header_row.load(Ordering::Relaxed),
    }
}

fn rows_page(session: &Session, start: u64, count: usize) -> RowsPage {
    let idx = session.index.read().unwrap_or_else(|e| e.into_inner());
    let view = session.view.read().unwrap_or_else(|e| e.into_inner());
    let ids: Option<&[u64]> = view.as_ref().and_then(|cache| cache.ids.as_deref());
    let total_rows = ids.map(|v| v.len() as u64).unwrap_or(idx.total_rows);
    let start = start.min(total_rows);
    let rows = engine::get_rows_view(
        session.source.data(),
        &idx,
        session.source.delimiter,
        ids,
        start,
        count,
    );
    let row_ids: Vec<u64> = match ids {
        Some(v) => {
            let end = start.saturating_add(rows.len() as u64).min(v.len() as u64);
            v[start as usize..end as usize].to_vec()
        }
        None => (start..start.saturating_add(rows.len() as u64)).collect(),
    };
    RowsPage {
        start,
        rows,
        row_ids,
        total_rows,
        columns: idx.columns,
        complete: idx.complete,
        capped: idx.capped,
    }
}

fn open_result(session: &Session) -> OpenResult {
    OpenResult {
        info: session_info(session),
        rows: rows_page(session, 0, 200),
    }
}

fn emit_progress(app: &tauri::AppHandle, session: &Session) {
    let idx = session.index.read().unwrap_or_else(|e| e.into_inner());
    let total_bytes = session.source.data().len() as u64;
    let raw_indexed = session.scanned_offset.load(Ordering::Relaxed).min(total_bytes);
    let indexed_bytes = if idx.complete || idx.capped { total_bytes } else { raw_indexed };
    let percent = if total_bytes == 0 {
        100
    } else {
        ((indexed_bytes as u128 * 100 / total_bytes as u128) as u32).min(100)
    };
    let payload = IndexProgress {
        job: session.job,
        indexed_bytes,
        total_bytes,
        percent,
        total_rows: idx.total_rows,
        columns: idx.columns,
        warnings: idx.warnings,
        complete: idx.complete,
        capped: idx.capped,
    };
    let _ = app.emit("index-progress", payload);
}

#[allow(clippy::too_many_arguments)]
fn install_session(
    app: &tauri::AppHandle,
    state: &AppState,
    job: u64,
    origin: Option<PathBuf>,
    name: String,
    is_sample: bool,
    source: engine::Source,
    seed: engine::Seed,
    sheets: Vec<String>,
    active_sheet: String,
    header_row: u64,
    layout_modes: Option<Vec<engine::ColumnType>>,
) -> Result<Arc<Session>, String> {
    let header_len = seed.header.len();
    let limit = if full_access() { None } else { Some(engine::FREE_ROW_LIMIT) };
    let resume_offset = seed.resume_offset;
    let resume_row = seed.resume_row;
    let start_columns = seed.columns;
    let start_warnings = seed.warnings;
    let needs_scan = !seed.complete && !seed.capped;
    let index = engine::IndexState {
        header: seed.header,
        anchors: seed.anchors,
        total_rows: seed.total_rows,
        columns: seed.columns,
        warnings: seed.warnings,
        complete: seed.complete,
        capped: seed.capped,
        data_offset: seed.data_offset,
    };
    let session = Arc::new(Session {
        job,
        origin,
        name,
        is_sample,
        source,
        layout_modes,
        index: RwLock::new(index),
        scan_cancel: AtomicBool::new(false),
        search_cancel: AtomicBool::new(false),
        search_gen: AtomicU64::new(0),
        profile_cancel: AtomicBool::new(false),
        profile_gen: AtomicU64::new(0),
        scanned_offset: AtomicU64::new(resume_offset as u64),
        sheets,
        active_sheet,
        header_row: AtomicU64::new(header_row),
        view: RwLock::new(None),
        view_cancel: AtomicBool::new(false),
        view_gen: AtomicU64::new(0),
        diff_cancel: AtomicBool::new(false),
        diff_gen: AtomicU64::new(0),
    });

    {
        let mut guard = state.session.lock().map_err(|_| "NO_SESSION".to_string())?;
        if let Some(old) = guard.take() {
            old.scan_cancel.store(true, Ordering::SeqCst);
            old.search_cancel.store(true, Ordering::SeqCst);
            old.search_gen.fetch_add(1, Ordering::SeqCst);
            old.profile_cancel.store(true, Ordering::SeqCst);
            old.profile_gen.fetch_add(1, Ordering::SeqCst);
            old.view_cancel.store(true, Ordering::SeqCst);
            old.view_gen.fetch_add(1, Ordering::SeqCst);
            old.diff_cancel.store(true, Ordering::SeqCst);
            old.diff_gen.fetch_add(1, Ordering::SeqCst);
        }
        *guard = Some(session.clone());
    }
    // 换表后旧 Diff 明细与新数据无关，直接作废，避免误导出上一份审计件。
    if let Ok(mut cached) = state.diff.lock() {
        *cached = None;
    }

    if needs_scan {
        let s = session.clone();
        let handle = app.clone();
        std::thread::spawn(move || {
            let mut off = resume_offset;
            let mut row = resume_row;
            let mut cols = start_columns;
            let mut warns = start_warnings;
            let mut last_emit = Instant::now() - Duration::from_millis(200);
            s.source.hint_sequential();
            loop {
                if s.scan_cancel.load(Ordering::Relaxed) {
                    s.source.hint_normal();
                    return;
                }
                let (chunk, anchors) = match s.source.scan_chunk(
                    header_len,
                    limit,
                    off,
                    row,
                    cols,
                    warns,
                    engine::SCAN_CHUNK_BYTES,
                ) {
                    Ok(v) => v,
                    Err(_) => engine::scan_chunk(
                        s.source.data(),
                        s.source.delimiter,
                        header_len,
                        limit,
                        off,
                        row,
                        cols,
                        warns,
                        engine::SCAN_CHUNK_BYTES,
                    ),
                };
                off = chunk.next_offset;
                row = chunk.total_rows;
                cols = chunk.columns;
                warns = chunk.warnings;
                s.source.release_scanned_prefix(off);
                let done = chunk.complete || chunk.capped;
                {
                    let mut idx = s.index.write().unwrap_or_else(|e| e.into_inner());
                    if !anchors.is_empty() {
                        idx.anchors.extend(anchors);
                    }
                    idx.total_rows = row;
                    idx.columns = cols;
                    idx.warnings = warns;
                    idx.complete = chunk.complete;
                    idx.capped = chunk.capped;
                }
                s.scanned_offset.store(off as u64, Ordering::Relaxed);
                if done || last_emit.elapsed() >= Duration::from_millis(100) {
                    emit_progress(&handle, &s);
                    last_emit = Instant::now();
                }
                if done {
                    s.source.hint_normal();
                    break;
                }
                std::thread::sleep(Duration::from_millis(1));
            }
        });
    }
    Ok(session)
}

fn is_workbook_path(p: &Path) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .is_some_and(|e| matches!(e.as_str(), "xlsx" | "xls"))
}

fn prepare_workbook(
    path: &Path,
    sheet: Option<&str>,
    header_row: u64,
    cache_dir: &Path,
    job: u64,
    limit: Option<u64>,
) -> Result<(engine::Source, engine::Seed, Vec<String>, String, Option<Vec<engine::ColumnType>>), String> {
    let csv_path = cache_dir.join(format!("job-{job}.sheet.csv"));
    let (sheets, active) = engine::convert_sheet_to_csv(path, sheet, &csv_path)?;
    let source = engine::source_from_temp_file(&csv_path, Some(b',')).inspect_err(|_| {
        let _ = std::fs::remove_file(&csv_path);
    })?;
    let seed = engine::build_seed_from_row(source.data(), source.delimiter, header_row, limit)?;
    // 工作簿来源：会话期缓存一份 XLSX 列模式，供导出与拆表继承（精度锁不退回数值）。
    let layout = engine::scan_xlsx_layout(
        source.data(),
        source.delimiter,
        None,
        None,
        &[],
    )
    .ok();
    let layout_modes = layout.map(|l| l.modes);
    Ok((source, seed, sheets, active, layout_modes))
}

#[tauri::command]
async fn open_file(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<OpenResult, String> {
    let p = PathBuf::from(&path);
    if engine::blocked_format(&p) {
        return Err("FORMAT_NOT_YET_SUPPORTED".to_string());
    }
    let name = p
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.clone());
    let job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let cache_dir = state.cache_dir.clone();
    let source_path = p.clone();
    let workbook = is_workbook_path(&p);
    let (source, seed, sheets, active, layout_modes) = tauri::async_runtime::spawn_blocking(
        move || -> Result<(engine::Source, engine::Seed, Vec<String>, String, Option<Vec<engine::ColumnType>>), String> {
            let limit = if full_access() { None } else { Some(engine::FREE_ROW_LIMIT) };
            if workbook {
                prepare_workbook(&source_path, None, 0, &cache_dir, job, limit)
            } else {
                let source = engine::prepare_source(&source_path, None, None, &cache_dir, job)?;
                let seed = engine::build_seed_from_row(source.data(), source.delimiter, 0, limit)?;
                Ok((source, seed, Vec::new(), String::new(), None))
            }
        },
    )
    .await
    .map_err(|e| e.to_string())?
    .inspect_err(|_| rocktier_core::diagnostics::record_error("TABLE_OPEN_FAILED", "table open failed"))?;
    let session = install_session(
        &app,
        state.inner(),
        job,
        Some(p),
        name,
        false,
        source,
        seed,
        sheets,
        active,
        0,
        layout_modes,
    )?;
    Ok(open_result(&session))
}

#[tauri::command]
async fn open_sample(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<OpenResult, String> {
    let job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let (source, seed) = tauri::async_runtime::spawn_blocking(
        move || -> Result<(engine::Source, engine::Seed), String> {
            let source = engine::Source::from_owned(
                engine::sample_csv(engine::SAMPLE_ROWS),
                "UTF-8",
                b',',
            );
            let limit = if full_access() { None } else { Some(engine::FREE_ROW_LIMIT) };
            let seed = engine::build_seed_from_row(source.data(), source.delimiter, 0, limit)?;
            Ok((source, seed))
        },
    )
    .await
    .map_err(|e| e.to_string())??;
    let session = install_session(
        &app,
        state.inner(),
        job,
        None,
        "orders-sample.csv".to_string(),
        true,
        source,
        seed,
        Vec::new(),
        String::new(),
        0,
        None,
    )?;
    Ok(open_result(&session))
}

#[tauri::command]
async fn reopen_session(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    encoding: Option<String>,
    delimiter: Option<String>,
) -> Result<OpenResult, String> {
    let old = current_session(state.inner())?;
    let origin = old.origin.clone();
    let name = old.name.clone();
    let is_sample = old.is_sample;
    let active_old = old.active_sheet.clone();
    let header_row = old.header_row.load(Ordering::Relaxed);
    drop(old);
    let forced_enc = encoding.and_then(|e| {
        let t = e.trim().to_string();
        if t.is_empty() || t.eq_ignore_ascii_case("auto") {
            None
        } else {
            Some(t)
        }
    });
    let forced_delim = parse_delimiter_opt(delimiter.as_deref())?;
    let job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let cache_dir = state.cache_dir.clone();

    if let Some(path) = origin.clone() {
        let p = path.clone();
        let workbook = is_workbook_path(&p);
        let (source, seed, sheets, active, layout_modes) = tauri::async_runtime::spawn_blocking(
            move || -> Result<(engine::Source, engine::Seed, Vec<String>, String, Option<Vec<engine::ColumnType>>), String> {
                let limit = if full_access() { None } else { Some(engine::FREE_ROW_LIMIT) };
                if workbook {
                    let sheet = if active_old.is_empty() { None } else { Some(active_old.as_str()) };
                    prepare_workbook(&p, sheet, header_row, &cache_dir, job, limit)
                } else {
                    let source = engine::prepare_source(
                        &p,
                        forced_enc.as_deref(),
                        forced_delim,
                        &cache_dir,
                        job,
                    )?;
                    let seed = engine::build_seed_from_row(
                        source.data(),
                        source.delimiter,
                        header_row,
                        limit,
                    )?;
                    Ok((source, seed, Vec::new(), String::new(), None))
                }
            },
        )
        .await
        .map_err(|e| e.to_string())??;
        let session = install_session(
            &app,
            state.inner(),
            job,
            Some(path),
            name,
            false,
            source,
            seed,
            sheets,
            active,
            header_row,
            layout_modes,
        )?;
        Ok(open_result(&session))
    } else {
        let (source, seed) = tauri::async_runtime::spawn_blocking(
            move || -> Result<(engine::Source, engine::Seed), String> {
                let source = engine::Source::from_owned(
                    engine::sample_csv(engine::SAMPLE_ROWS),
                    "UTF-8",
                    forced_delim.unwrap_or(b','),
                );
                let limit = if full_access() { None } else { Some(engine::FREE_ROW_LIMIT) };
                let seed = engine::build_seed_from_row(source.data(), source.delimiter, header_row, limit)?;
                Ok((source, seed))
            },
        )
        .await
        .map_err(|e| e.to_string())??;
        let session = install_session(
            &app,
            state.inner(),
            job,
            None,
            name,
            is_sample,
            source,
            seed,
            Vec::new(),
            String::new(),
            header_row,
            None,
        )?;
        Ok(open_result(&session))
    }
}

#[tauri::command]
async fn switch_sheet(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    name: String,
) -> Result<OpenResult, String> {
    let old = current_session(state.inner())?;
    let origin = old.origin.clone().ok_or_else(|| "NO_SESSION".to_string())?;
    let sheet_name = old.name.clone();
    let is_sample = old.is_sample;
    if old.sheets.is_empty() || !old.sheets.iter().any(|s| s == &name) {
        return Err("NO_SHEET".to_string());
    }
    let paths = old.sheets.clone();
    drop(old);
    let job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let cache_dir = state.cache_dir.clone();
    let source_path = origin.clone();
    let requested = name.clone();
    let (source, seed, sheets, active, layout_modes) = tauri::async_runtime::spawn_blocking(
        move || -> Result<(engine::Source, engine::Seed, Vec<String>, String, Option<Vec<engine::ColumnType>>), String> {
            let limit = if full_access() { None } else { Some(engine::FREE_ROW_LIMIT) };
            prepare_workbook(&source_path, Some(requested.as_str()), 0, &cache_dir, job, limit)
        },
    )
    .await
    .map_err(|e| e.to_string())??;
    let session = install_session(
        &app,
        state.inner(),
        job,
        Some(origin),
        sheet_name,
        is_sample,
        source,
        seed,
        if sheets.is_empty() { paths } else { sheets },
        active,
        0,
        layout_modes,
    )?;
    Ok(open_result(&session))
}

#[tauri::command]
async fn set_header_row(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    row_index: u64,
) -> Result<OpenResult, String> {
    let old = current_session(state.inner())?;
    let origin = old.origin.clone();
    let name = old.name.clone();
    let is_sample = old.is_sample;
    let sheets_old = old.sheets.clone();
    let active_old = old.active_sheet.clone();
    let old_encoding = old.source.encoding.clone();
    let old_delimiter = old.source.delimiter;
    drop(old);
    let job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let cache_dir = state.cache_dir.clone();
    if let Some(path) = origin.clone() {
        let p = path.clone();
        let workbook = is_workbook_path(&p);
        let active_for = active_old.clone();
        let (source, seed, sheets, active, layout_modes) = tauri::async_runtime::spawn_blocking(
            move || -> Result<(engine::Source, engine::Seed, Vec<String>, String, Option<Vec<engine::ColumnType>>), String> {
                let limit = if full_access() { None } else { Some(engine::FREE_ROW_LIMIT) };
                if workbook {
                    let sheet = if active_for.is_empty() { None } else { Some(active_for.as_str()) };
                    prepare_workbook(&p, sheet, row_index, &cache_dir, job, limit)
                } else {
                    let forced_enc = if old_encoding.trim().is_empty() {
                        None
                    } else {
                        Some(old_encoding.as_str())
                    };
                    let source = engine::prepare_source(
                        &p,
                        forced_enc,
                        Some(old_delimiter),
                        &cache_dir,
                        job,
                    )?;
                    let seed = engine::build_seed_from_row(
                        source.data(),
                        source.delimiter,
                        row_index,
                        limit,
                    )?;
                    Ok((source, seed, Vec::new(), String::new(), None))
                }
            },
        )
        .await
        .map_err(|e| e.to_string())??;
        let session = install_session(
            &app,
            state.inner(),
            job,
            Some(path),
            name,
            false,
            source,
            seed,
            if sheets.is_empty() { sheets_old } else { sheets },
            if active.is_empty() { active_old } else { active },
            row_index,
            layout_modes,
        )?;
        Ok(open_result(&session))
    } else {
        let (source, seed) = tauri::async_runtime::spawn_blocking(
            move || -> Result<(engine::Source, engine::Seed), String> {
                let source = engine::Source::from_owned(
                    engine::sample_csv(engine::SAMPLE_ROWS),
                    "UTF-8",
                    old_delimiter,
                );
                let limit = if full_access() { None } else { Some(engine::FREE_ROW_LIMIT) };
                let seed = engine::build_seed_from_row(source.data(), source.delimiter, row_index, limit)?;
                Ok((source, seed))
            },
        )
        .await
        .map_err(|e| e.to_string())??;
        let session = install_session(
            &app,
            state.inner(),
            job,
            None,
            name,
            is_sample,
            source,
            seed,
            Vec::new(),
            String::new(),
            row_index,
            None,
        )?;
        Ok(open_result(&session))
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ViewStatus {
    active: bool,
    matched_rows: u64,
    total_rows: u64,
    cancelled: bool,
    building: bool,
}

#[tauri::command]
async fn set_view_transform(
    state: tauri::State<'_, AppState>,
    transform: engine::ViewTransform,
) -> Result<ViewStatus, String> {
    let session = current_session(state.inner())?;
    let generation = session.view_gen.fetch_add(1, Ordering::SeqCst) + 1;
    session.view_cancel.store(false, Ordering::SeqCst);
    let s = session.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<ViewStatus, String> {
        let idx = s.index.read().unwrap_or_else(|e| e.into_inner()).clone();
        let is_cancelled = || {
            s.view_cancel.load(Ordering::Relaxed)
                || s.view_gen.load(Ordering::SeqCst) != generation
        };
        let outcome = engine::build_view(
            s.source.data(),
            &idx,
            s.source.delimiter,
            &transform,
            &is_cancelled,
        )?;
        if outcome.cancelled || is_cancelled() {
            return Ok(ViewStatus {
                active: false,
                matched_rows: 0,
                total_rows: idx.total_rows,
                cancelled: true,
                building: false,
            });
        }
        let active = transform.has_row_transform();
        let ids = if active { Some(outcome.row_ids) } else { None };
        let matched = if active { outcome.matched } else { idx.total_rows };
        {
            let mut guard = s.view.write().unwrap_or_else(|e| e.into_inner());
            *guard = Some(ViewCache { ids });
        }
        Ok(ViewStatus {
            active,
            matched_rows: matched,
            total_rows: idx.total_rows,
            cancelled: false,
            building: false,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn map_rows_to_view(
    state: tauri::State<'_, AppState>,
    rows: Vec<u64>,
) -> Result<Vec<Option<u64>>, String> {
    let session = current_session(state.inner())?;
    let view = session.view.read().unwrap_or_else(|e| e.into_inner());
    let Some(ids) = view.as_ref().and_then(|cache| cache.ids.as_deref()) else {
        return Ok(rows.into_iter().map(Some).collect());
    };
    let wanted: HashSet<u64> = rows.iter().copied().collect();
    let mut lookup: HashMap<u64, u64> = HashMap::new();
    for (idx, raw) in ids.iter().enumerate() {
        if wanted.contains(raw) {
            lookup.insert(*raw, idx as u64);
        }
    }
    Ok(rows
        .into_iter()
        .map(|raw| lookup.get(&raw).copied())
        .collect())
}

#[tauri::command]
fn cancel_view_transform(state: tauri::State<'_, AppState>) -> Result<(), String> {
    if let Ok(guard) = state.session.lock() {
        if let Some(session) = guard.as_ref() {
            session.view_cancel.store(true, Ordering::SeqCst);
            session.view_gen.fetch_add(1, Ordering::SeqCst);
        }
    }
    Ok(())
}

fn materialized_view_source(
    session: &Session,
    transform: &engine::ViewTransform,
    cache_dir: &Path,
    job: u64,
    max_rows: Option<u64>,
) -> Result<engine::Source, String> {
    let idx = session.index.read().unwrap_or_else(|e| e.into_inner()).clone();
    let tmp_path = cache_dir.join(format!("view-{job}.csv"));
    if let Err(error) = engine::materialize_view_csv_file(
        session.source.data(),
        &idx,
        session.source.delimiter,
        transform,
        &tmp_path,
        max_rows,
        &|| false,
    ) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(error);
    }
    engine::source_from_temp_file(&tmp_path, Some(b',')).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp_path);
    })
}

#[tauri::command]
fn get_rows(
    state: tauri::State<'_, AppState>,
    start: u64,
    count: usize,
) -> Result<RowsPage, String> {
    let session = current_session(state.inner())?;
    Ok(rows_page(&session, start, count.min(2000)))
}

fn same_path(a: &Path, b: &Path) -> bool {
    if let (Ok(ca), Ok(cb)) = (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        return ca == cb;
    }
    let parent_a = a.parent().and_then(|p| std::fs::canonicalize(p).ok());
    let parent_b = b.parent().and_then(|p| std::fs::canonicalize(p).ok());
    let name_a = a.file_name().map(|n| n.to_string_lossy().to_lowercase());
    let name_b = b.file_name().map(|n| n.to_string_lossy().to_lowercase());
    parent_a.is_some() && parent_a == parent_b && name_a.is_some() && name_a == name_b
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn export_table(
    state: tauri::State<'_, AppState>,
    dest: String,
    format: String,
    delimiter: String,
    scope: String,
    header: bool,
    formula_guard: bool,
    overrides: Vec<engine::ColumnOverride>,
    filter: Option<engine::ColumnFilter>,
    dedupe_column: Option<usize>,
    view: Option<engine::ViewTransform>,
) -> Result<engine::ExportResult, String> {
    let format = format.trim().to_ascii_lowercase();
    let out_delim = match format.as_str() {
        "csv" | "tsv" => Some(delimiter_from_str(&delimiter)?),
        "xlsx" => None,
        _ => return Err("INVALID_FORMAT".to_string()),
    };
    let session = current_session(state.inner())?;
    let dest_path = PathBuf::from(&dest);
    if let Some(origin) = &session.origin {
        if same_path(origin, &dest_path) {
            return Err("SAME_AS_SOURCE".to_string());
        }
    }
    let row_limit = export_row_limit(&session, &scope)?;
    let cleaned = filter.is_some() || dedupe_column.is_some();
    let cache_dir = state.cache_dir.clone();
    let job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        let view_source: Option<engine::Source> = match view.as_ref() {
            Some(v) if !v.is_identity() => {
                let max_rows = if cleaned { None } else { row_limit };
                Some(materialized_view_source(&session, v, &cache_dir, job, max_rows)?)
            }
            _ => None,
        };
        let (data, in_delim) = match &view_source {
            Some(src) => (src.data(), src.delimiter),
            None => (session.source.data(), session.source.delimiter),
        };
        match out_delim {
            Some(d) if cleaned => engine::export_clean_csv(
                data,
                in_delim,
                &dest_path,
                d,
                header,
                row_limit,
                formula_guard,
                filter.as_ref(),
                dedupe_column,
            ),
            Some(d) => engine::export_csv(
                data,
                in_delim,
                &dest_path,
                d,
                header,
                row_limit,
                formula_guard,
            ),
            None if cleaned => engine::export_xlsx_clean(
                data,
                in_delim,
                &dest_path,
                header,
                row_limit,
                &overrides,
                filter.as_ref(),
                dedupe_column,
            ),
            None => engine::export_xlsx(
                data,
                in_delim,
                &dest_path,
                header,
                row_limit,
                &overrides,
                session.layout_modes.as_deref(),
            ),
        }
    })
    .await
    .map_err(|e| e.to_string())?
    .inspect_err(|_| rocktier_core::diagnostics::record_error("TABLE_EXPORT_FAILED", "table export failed"))
}

fn export_row_limit(session: &Session, scope: &str) -> Result<Option<u64>, String> {
    match scope {
        "preview" => Ok(Some(engine::FREE_ROW_LIMIT)),
        "all" => {
            ensure_pro_allowed()?;
            let (complete, capped) = {
                let idx = session.index.read().unwrap_or_else(|e| e.into_inner());
                (idx.complete, idx.capped)
            };
            if !complete {
                return Err(if capped { "INDEX_LIMITED" } else { "INDEX_BUSY" }.to_string());
            }
            Ok(None)
        }
        _ => Err("INVALID_SCOPE".to_string()),
    }
}

#[tauri::command]
async fn plan_xlsx_export(
    state: tauri::State<'_, AppState>,
    scope: String,
    overrides: Vec<engine::ColumnOverride>,
    view: Option<engine::ViewTransform>,
) -> Result<engine::XlsxPlan, String> {
    let session = current_session(state.inner())?;
    let row_limit = export_row_limit(&session, &scope)?;
    let scan_rows = row_limit.unwrap_or(1000).min(1000);
    let cache_dir = state.cache_dir.clone();
    let job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(v) = view.as_ref().filter(|v| !v.is_identity()) {
            let source = materialized_view_source(&session, v, &cache_dir, job, Some(scan_rows))?;
            engine::plan_xlsx(source.data(), source.delimiter, &overrides, scan_rows)
        } else {
            engine::plan_xlsx(
                session.source.data(),
                session.source.delimiter,
                &overrides,
                scan_rows,
            )
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn find_cells(
    state: tauri::State<'_, AppState>,
    query: String,
    from_row: u64,
    case_sensitive: bool,
) -> Result<SearchResult, String> {
    let session = current_session(state.inner())?;
    let gen = session.search_gen.fetch_add(1, Ordering::SeqCst) + 1;
    session.search_cancel.store(false, Ordering::SeqCst);
    let s = session.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let idx = s.index.read().unwrap_or_else(|e| e.into_inner()).clone();
        let outcome = engine::find_cells(
            s.source.data(),
            &idx,
            s.source.delimiter,
            &query,
            from_row,
            case_sensitive,
            500,
            &|| {
                s.search_cancel.load(Ordering::Relaxed)
                    || s.search_gen.load(Ordering::SeqCst) != gen
            },
        );
        SearchResult {
            hits: outcome.hits,
            cancelled: outcome.cancelled,
            scanned_rows: outcome.scanned_rows,
            complete: outcome.complete,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn cancel_search(state: tauri::State<'_, AppState>) -> Result<(), String> {
    if let Ok(guard) = state.session.lock() {
        if let Some(session) = guard.as_ref() {
            session.search_cancel.store(true, Ordering::SeqCst);
            session.search_gen.fetch_add(1, Ordering::SeqCst);
        }
    }
    Ok(())
}

/* ── 列统计 / 桌面 Sheet Rescue ───────────────────────────────────── */

#[tauri::command]
async fn profile_column(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    column: usize,
) -> Result<engine::ColumnProfile, String> {
    let session = current_session(state.inner())?;
    let generation = session.profile_gen.fetch_add(1, Ordering::SeqCst) + 1;
    session.profile_cancel.store(false, Ordering::SeqCst);
    let s = session.clone();
    let handle = app.clone();
    let row_limit = if full_access() {
        None
    } else {
        Some(engine::FREE_ROW_LIMIT)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let last_emit = std::cell::Cell::new(Instant::now() - Duration::from_millis(200));
        let is_cancelled = || {
            s.profile_cancel.load(Ordering::Relaxed)
                || s.profile_gen.load(Ordering::SeqCst) != generation
        };
        let on_progress = |rows: u64| {
            if last_emit.get().elapsed() >= Duration::from_millis(150) {
                last_emit.set(Instant::now());
                let _ = handle.emit(
                    "profile-progress",
                    ProfileProgress {
                        job: s.job,
                        column,
                        scanned_rows: rows,
                    },
                );
            }
        };
        s.source
            .profile_column(column, row_limit, &is_cancelled, &on_progress)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cancel_profile(state: tauri::State<'_, AppState>) -> Result<(), String> {
    if let Ok(guard) = state.session.lock() {
        if let Some(session) = guard.as_ref() {
            session.profile_cancel.store(true, Ordering::SeqCst);
            session.profile_gen.fetch_add(1, Ordering::SeqCst);
        }
    }
    Ok(())
}

#[tauri::command]
async fn rescue_sheet(src: String, dest: String) -> Result<engine::RescueResult, String> {
    let src_path = PathBuf::from(&src);
    let dest_path = PathBuf::from(&dest);
    if same_path(&src_path, &dest_path) {
        return Err("SAME_AS_SOURCE".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || engine::rescue_sheet(&src_path, &dest_path))
        .await
        .map_err(|e| e.to_string())?
        .inspect_err(|_| {
            rocktier_core::diagnostics::record_error("TABLE_RESCUE_FAILED", "sheet rescue failed")
        })
}

/* ── T1-3 多表合并 / 按列拆表 / 打开输出文件夹 ─────────────────────── */

#[tauri::command]
async fn merge_tables(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
    dest: String,
    options: engine::MergeOptions,
) -> Result<engine::MergeResult, String> {
    ensure_pro_allowed()?;
    let cache_dir = state.cache_dir.clone();
    let job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let dest_path = PathBuf::from(&dest);
    let inputs: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
    tauri::async_runtime::spawn_blocking(move || {
        let expanded = engine::expand_input_paths(&inputs)?;
        for path in &expanded {
            if same_path(path, &dest_path) {
                return Err("SAME_AS_SOURCE".to_string());
            }
        }
        engine::merge_tables(&expanded, &dest_path, &options, &cache_dir, job, &|| false)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn split_table_by_column(
    state: tauri::State<'_, AppState>,
    column: usize,
    out_dir: String,
    options: engine::SplitOptions,
) -> Result<engine::SplitResult, String> {
    ensure_pro_allowed()?;
    let session = current_session(state.inner())?;
    let cache_dir = state.cache_dir.clone();
    let job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let out_path = PathBuf::from(&out_dir);
    tauri::async_runtime::spawn_blocking(move || {
        let idx = session.index.read().unwrap_or_else(|e| e.into_inner()).clone();
        if !idx.complete {
            return Err(if idx.capped { "INDEX_LIMITED" } else { "INDEX_BUSY" }.to_string());
        }
        engine::split_table_by_column(
            session.source.data(),
            &idx,
            session.source.delimiter,
            column,
            &out_path,
            &options,
            &cache_dir,
            job,
            session.layout_modes.as_deref(),
            &|| false,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/* ── 双表 Diff ────────────────────────────────────────────────────── */

/// Diff 引擎以文件为输入：视图未改动且有源文件时直接比原文件，否则把当前视图落成临时
/// CSV。返回 `(path, 是否临时文件)`，临时文件由调用方在比对结束后删除。
fn diff_left_path(
    session: &Session,
    transform: &engine::ViewTransform,
    cache_dir: &Path,
    job: u64,
    max_rows: Option<u64>,
) -> Result<(PathBuf, bool), String> {
    if transform.is_identity() {
        if let Some(origin) = &session.origin {
            return Ok((origin.clone(), false));
        }
    }
    let idx = session.index.read().unwrap_or_else(|e| e.into_inner()).clone();
    let tmp = cache_dir.join(format!("diff-{job}-left.csv"));
    if let Err(error) = engine::materialize_view_csv_file(
        session.source.data(),
        &idx,
        session.source.delimiter,
        transform,
        &tmp,
        max_rows,
        &|| false,
    ) {
        let _ = std::fs::remove_file(&tmp);
        return Err(error);
    }
    Ok((tmp, true))
}

#[tauri::command]
async fn diff_tables(
    state: tauri::State<'_, AppState>,
    right: String,
    options: engine::DiffOptions,
    view: Option<engine::ViewTransform>,
) -> Result<engine::DiffSummary, String> {
    let session = current_session(state.inner())?;
    let cache_dir = state.cache_dir.clone();
    let left_job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let right_job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let right_path = PathBuf::from(&right);
    let transform = view.unwrap_or_default();
    // 试用态两侧都只比前 FREE_ROW_LIMIT 行，够看清差异，完整审计留在购买后。
    let row_cap = if full_access() {
        None
    } else {
        Some(engine::FREE_ROW_LIMIT)
    };
    let generation = session.diff_gen.fetch_add(1, Ordering::SeqCst) + 1;
    session.diff_cancel.store(false, Ordering::SeqCst);
    let report = tauri::async_runtime::spawn_blocking(move || -> Result<engine::DiffReport, String> {
        let is_cancelled = || {
            session.diff_cancel.load(Ordering::Relaxed)
                || session.diff_gen.load(Ordering::SeqCst) != generation
        };
        let (left_path, temp) = diff_left_path(&session, &transform, &cache_dir, left_job, row_cap)?;
        let result = engine::diff_tables(
            &left_path,
            &right_path,
            &options,
            &cache_dir,
            [left_job, right_job],
            row_cap,
            &is_cancelled,
        );
        if temp {
            let _ = std::fs::remove_file(&left_path);
        }
        result
    })
    .await
    .map_err(|e| e.to_string())??;

    let summary = report.summary();
    *state.diff.lock().map_err(|_| "DIFF_LOCK".to_string())? = Some(report);
    Ok(summary)
}

#[tauri::command]
fn get_diff_rows(
    state: tauri::State<'_, AppState>,
    start: u64,
    count: usize,
) -> Result<Vec<engine::DiffRow>, String> {
    let guard = state.diff.lock().map_err(|_| "DIFF_LOCK".to_string())?;
    let report = guard.as_ref().ok_or_else(|| "NO_DIFF".to_string())?;
    Ok(report.page(start, count.min(500)))
}

#[tauri::command]
async fn suggest_diff_keys(
    state: tauri::State<'_, AppState>,
    right: String,
) -> Result<Vec<engine::DiffKeySuggestion>, String> {
    let session = current_session(state.inner())?;
    let cache_dir = state.cache_dir.clone();
    let left_job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let right_job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let right_path = PathBuf::from(&right);
    tauri::async_runtime::spawn_blocking(move || {
        // 候选主键只看列的离散度，跟排序/筛选无关，因此固定取原始行、不限行数。
        let (left_path, temp) = diff_left_path(
            &session,
            &engine::ViewTransform::default(),
            &cache_dir,
            left_job,
            None,
        )?;
        let result = engine::recommend_diff_keys(&left_path, &right_path, &cache_dir, [left_job, right_job]);
        if temp {
            let _ = std::fs::remove_file(&left_path);
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cancel_diff(state: tauri::State<'_, AppState>) -> Result<(), String> {
    if let Ok(guard) = state.session.lock() {
        if let Some(session) = guard.as_ref() {
            session.diff_cancel.store(true, Ordering::SeqCst);
            session.diff_gen.fetch_add(1, Ordering::SeqCst);
        }
    }
    Ok(())
}

#[tauri::command]
async fn export_diff_audit(
    state: tauri::State<'_, AppState>,
    dest: String,
) -> Result<engine::DiffExportResult, String> {
    ensure_pro_allowed()?;
    let report = state
        .diff
        .lock()
        .map_err(|_| "DIFF_LOCK".to_string())?
        .clone()
        .ok_or_else(|| "NO_DIFF".to_string())?;
    let dest_path = PathBuf::from(&dest);
    tauri::async_runtime::spawn_blocking(move || engine::export_diff_audit(&report, &dest_path))
        .await
        .map_err(|e| e.to_string())?
}

/* ── T2-2 视觉样式转数据列 ─────────────────────────────────────────── */

/// 开表后探一眼 Excel 样式里藏了多少信息。CSV/TSV 与 `.xls` 没有 OOXML 部件，返回 `null` 让前端闭嘴。
#[tauri::command]
async fn scan_marks(path: String, sheet: Option<String>) -> Result<Option<normalize::MarksReport>, String> {
    let src = PathBuf::from(&path);
    let result = tauri::async_runtime::spawn_blocking(move || normalize::scan(&src, sheet.as_deref()))
        .await
        .map_err(|e| e.to_string())?;
    match result {
        Ok(report) => Ok(Some(report)),
        Err(err) if matches!(err.as_str(), "NOT_XLSX" | "NO_WORKSHEET" | "NO_SHEET") => Ok(None),
        Err(err) => {
            rocktier_core::diagnostics::record_error("TABLE_MARKS_SCAN_FAILED", "marks scan failed");
            Err(err)
        }
    }
}

/// 把合并区铺满、底色与删除线变成列、隐形字符清掉，写成一份 CSV 缓存；前端按普通文件重开即可。
#[tauri::command]
async fn normalize_table(
    state: tauri::State<'_, AppState>,
    path: String,
    sheet: Option<String>,
    options: normalize::NormalizeOptions,
) -> Result<normalize::NormalizeResult, String> {
    let src = PathBuf::from(&path);
    let job = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let dest = state.cache_dir.join(format!("normalize-{job}.csv"));
    tauri::async_runtime::spawn_blocking(move || normalize::apply(&src, sheet.as_deref(), &dest, &options))
        .await
        .map_err(|e| e.to_string())?
        .inspect_err(|_| {
            rocktier_core::diagnostics::record_error("TABLE_NORMALIZE_FAILED", "style normalization failed")
        })
}

#[tauri::command]
fn open_output_folder(app: tauri::AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

/* ── 外部链接与菜单 ───────────────────────────────────────────────── */

#[tauri::command]
fn open_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let allowed = url::Url::parse(&url).is_ok_and(|u| match u.scheme() {
        "mailto" => true,
        "https" => match u.host_str() {
            Some("rocktier.com") | Some("www.rocktier.com") => true,
            Some("github.com") => u.path().starts_with("/Rocktier/"),
            _ => false,
        },
        _ => false,
    });
    if !allowed {
        return Err("URL not allowed".to_string());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
fn fullscreen_label(lang: &str) -> &'static str {
    match lang.split(['-', '_']).next().unwrap_or("") {
        "zh" => "切换全屏",
        _ => "Toggle Full Screen",
    }
}

struct MenuStrings {
    app: &'static str,
    file: &'static str,
    edit: &'static str,
    window: &'static str,
    open: &'static str,
    export: &'static str,
    find: &'static str,
    help: &'static str,
    license: &'static str,
    website: &'static str,
    support: &'static str,
    about: &'static str,
    quit: &'static str,
}

impl MenuStrings {
    fn for_lang(lang: &str) -> Self {
        let code = lang.split(['-', '_']).next().unwrap_or("");
        match code {
            "zh" => Self {
                app: "Rocktier Table",
                file: "文件",
                edit: "编辑",
                window: "窗口",
                open: "打开…",
                export: "导出…",
                find: "查找…",
                help: "帮助",
                license: "许可与激活…",
                website: "访问 rocktier.com",
                support: "获取支持",
                about: "关于 Rocktier Table",
                quit: "退出 Rocktier Table",
            },
            _ => Self {
                app: "Rocktier Table",
                file: "File",
                edit: "Edit",
                window: "Window",
                open: "Open…",
                export: "Export…",
                find: "Find…",
                help: "Help",
                license: "License…",
                website: "Visit rocktier.com",
                support: "Get Support",
                about: "About Rocktier Table",
                quit: "Quit Rocktier Table",
            },
        }
    }
}

#[tauri::command]
fn build_menu(app: tauri::AppHandle, lang: String) -> Result<(), String> {
    let m = MenuStrings::for_lang(&lang);
    let ml = rocktier_core::menu_labels::MenuLabels::for_lang(&lang);

    let open_i = MenuItem::with_id(&app, "open", m.open, true, Some("CmdOrCtrl+O"))
        .map_err(|e| e.to_string())?;
    let export_i = MenuItem::with_id(&app, "export", m.export, true, Some("CmdOrCtrl+E"))
        .map_err(|e| e.to_string())?;
    let find_i = MenuItem::with_id(&app, "find", m.find, true, Some("CmdOrCtrl+F"))
        .map_err(|e| e.to_string())?;

    let app_menu = Submenu::with_items(
        &app,
        m.app,
        true,
        &[
            &PredefinedMenuItem::about(
                &app,
                Some(m.about),
                Some(AboutMetadata {
                    version: Some(env!("CARGO_PKG_VERSION").to_string()),
                    copyright: Some("Copyright 2026 Rocktier".to_string()),
                    ..Default::default()
                }),
            )
            .map_err(|e| e.to_string())?,
            &PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::hide(&app, Some(ml.hide)).map_err(|e| e.to_string())?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::hide_others(&app, Some(ml.hide_others)).map_err(|e| e.to_string())?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::show_all(&app, Some(ml.show_all)).map_err(|e| e.to_string())?,
            &PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?,
            &MenuItem::with_id(
                &app,
                "quit",
                m.quit,
                true,
                rocktier_core::shortcuts::quit_accelerator(cfg!(target_os = "windows")),
            )
            .map_err(|e| e.to_string())?,
        ],
    )
    .map_err(|e| e.to_string())?;

    let file_menu = Submenu::with_items(
        &app,
        m.file,
        true,
        &[
            &open_i,
            &export_i,
            &PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?,
            &PredefinedMenuItem::close_window(&app, Some(ml.close_window))
                .map_err(|e| e.to_string())?,
        ],
    )
    .map_err(|e| e.to_string())?;

    let edit_menu = Submenu::with_items(
        &app,
        m.edit,
        true,
        &[
            &PredefinedMenuItem::undo(&app, Some(ml.undo)).map_err(|e| e.to_string())?,
            &PredefinedMenuItem::redo(&app, Some(ml.redo)).map_err(|e| e.to_string())?,
            &PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?,
            &PredefinedMenuItem::cut(&app, Some(ml.cut)).map_err(|e| e.to_string())?,
            &PredefinedMenuItem::copy(&app, Some(ml.copy)).map_err(|e| e.to_string())?,
            &PredefinedMenuItem::paste(&app, Some(ml.paste)).map_err(|e| e.to_string())?,
            &PredefinedMenuItem::select_all(&app, Some(ml.select_all))
                .map_err(|e| e.to_string())?,
            &PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?,
            &find_i,
        ],
    )
    .map_err(|e| e.to_string())?;

    let window_menu = Submenu::with_items(
        &app,
        m.window,
        true,
        &[
            #[cfg(target_os = "windows")]
            &MenuItem::with_id(&app, "win-minimize", ml.minimize, true, None::<&str>)
                .map_err(|e| e.to_string())?,
            #[cfg(not(target_os = "windows"))]
            &PredefinedMenuItem::minimize(&app, Some(ml.minimize)).map_err(|e| e.to_string())?,
            &PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::fullscreen(&app, Some(ml.fullscreen))
                .map_err(|e| e.to_string())?,
            #[cfg(target_os = "windows")]
            &MenuItem::with_id(&app, "win-fullscreen", fullscreen_label(&lang), true, None::<&str>)
                .map_err(|e| e.to_string())?,
        ],
    )
    .map_err(|e| e.to_string())?;

    // 商店渠道不出 Help 菜单：官网/授权入口会引向应用外购买（政策 10.8.2 / 10.8.4）。
    let help_menu = if crate::license::channel() == "direct" {
        let license_i = MenuItem::with_id(&app, "license", m.license, true, None::<&str>)
            .map_err(|e| e.to_string())?;
        let site_i = MenuItem::with_id(&app, "website", m.website, true, None::<&str>)
            .map_err(|e| e.to_string())?;
        let support_i = MenuItem::with_id(&app, "support", m.support, true, None::<&str>)
            .map_err(|e| e.to_string())?;
        let diag_i = MenuItem::with_id(
            &app,
            "export-diagnostics",
            rocktier_core::diagnostics::menu_label(&lang),
            true,
            None::<&str>,
        )
        .map_err(|e| e.to_string())?;
        Some(
            Submenu::with_items(
                &app,
                m.help,
                true,
                &[&license_i, &site_i, &support_i, &diag_i],
            )
            .map_err(|e| e.to_string())?,
        )
    } else {
        None
    };

    let menu = match help_menu.as_ref() {
        Some(help) => Menu::with_items(
            &app,
            &[&app_menu, &file_menu, &edit_menu, &window_menu, help],
        ),
        None => Menu::with_items(
            &app,
            &[&app_menu, &file_menu, &edit_menu, &window_menu],
        ),
    }
    .map_err(|e| e.to_string())?;

    app.set_menu(menu).map_err(|e| e.to_string())?;
    rocktier_core::window_outer_state!(app);
    Ok(())
}

fn build_default_menu(app: tauri::AppHandle) -> Result<(), String> {
    build_menu(app, "en".to_string())
}

#[tauri::command]
fn record_client_error(code: String, detail: String) {
    rocktier_core::diagnostics::record_client_error(&code, &detail);
}

#[tauri::command]
fn request_app_review() -> bool {
    crate::license::channel() == "mas" && rocktier_storekit::request_review()
}

pub fn run() {
    let builder = tauri::Builder::default()
        // 菜单事件监听只注册一次（build_menu 会随语言反复重建菜单）。
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "quit" {
                match app.get_webview_window("main") {
                    Some(window) => {
                        let _ = window.close();
                    }
                    None => app.exit(0),
                }
                return;
            }
            if event.id().as_ref() == "export-diagnostics" {
                rocktier_core::export_diagnostics!(app, "Rocktier Table");
                return;
            }
            if event.id().as_ref() == "win-fullscreen" {
                if let Some(win) = app.webview_windows().values().next().cloned() {
                    let _ = win.set_fullscreen(!win.is_fullscreen().unwrap_or(false));
                }
                return;
            }
            if event.id().as_ref() == "win-minimize" {
                if let Some(win) = app.webview_windows().values().next().cloned() {
                    let _ = win.minimize();
                }
                return;
            }
            let _ = app.emit("menu-action", event.id().as_ref());
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle().to_owned();
            let cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("rocktier-table"));
            let _ = std::fs::create_dir_all(&cache_dir);
            app.manage(AppState {
                session: Mutex::new(None),
                next_job: AtomicU64::new(0),
                cache_dir,
                diff: Mutex::new(None),
            });
            if let Ok(dir) = app.path().app_data_dir() {
                rocktier_core::diagnostics::install_panic_hook(dir.clone());
                init_license_dir(dir);
            }
            init_app_handle(handle.clone());
            crate::license::warm_mas_cache();
            let _ = build_default_menu(handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            record_client_error,
            request_app_review,
            open_file,
            open_sample,
            reopen_session,
            get_rows,
            export_table,
            plan_xlsx_export,
            find_cells,
            cancel_search,
            profile_column,
            cancel_profile,
            rescue_sheet,
            license_status,
            store_receipt,
            clear_receipt,
            report_machine_fingerprint,
            mas_purchase,
            mas_restore,
            open_url,
            build_menu,
            switch_sheet,
            set_header_row,
            set_view_transform,
            map_rows_to_view,
            cancel_view_transform,
            merge_tables,
            split_table_by_column,
            diff_tables,
            get_diff_rows,
            suggest_diff_keys,
            cancel_diff,
            export_diff_audit,
            scan_marks,
            normalize_table,
            open_output_folder,
        ]);

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    app.run(|_app_handle, _event| {});
}
