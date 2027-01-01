use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use image::ImageReader;
use tauri::{AppHandle, Emitter, Manager, State};
use base64::Engine as _;

// 授权：试用状态与回执验签（单一来源 docs/rocktier/license.rs，规程 FAMILY-LICENSE.md）。
// 写命令的拦截在下方 ensure_write_allowed；Pic2WebP 的写命令只有 start_convert
// （转换产出新文件），其余命令（缩略图/磁盘探测/取消等只读或控制操作）一律不拦。
/// 家族内唯一的产品标识，用作试用记录的副存储命名空间。
///
/// 必须与 `tauri.conf.json` 的 `bundle.identifier` 逐字一致 ——
/// 副存储按它分文件，改了会导致老用户的试用记录读不到（等于白送 7 天）。
/// 改动时两处必须同步。
pub const APP_KEY: &str = "Rocktier.RocktierPic2WebP";

pub mod license;
// 试用地基与机器指纹来自家族共享 crate（2026-12-04）：原先 8 款各抄一份 520 行，
// 改一处漏七处。re-export 成同名模块，`crate::trial::xxx` 的调用点一行不动。
pub use rocktier_core::trial;
// 系统共享菜单（macOS）：逻辑在 `crates/rocktier-core`，8 款共用一份 ——
// 「投递主线程 + 回传结果 + 平台分叉」这三十行若各写一遍就是 8 个漂移点。
// 包一层模块不是洁癖：`#[macro_export]` 会把 tauri 生成的 `__cmd__share_items`
// 提到 crate root，命令定义在 root 就与它撞名（E0255）。
mod share {
    rocktier_core::share_sheet_command!(share_items);
}

/* ── 授权：试用与激活（见 license.rs 的模块说明）────────────────────── */

/// 试用与授权状态的落盘目录。由 `setup()` 注入。
///
/// 用全局而不是给 start_convert 各加一个参数：那会让命令签名多一个与业务无关的
/// 参数，而它也不是业务状态，读它不需要与转换状态同步。
static LICENSE_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// 供闸门发事件用。setup 注入；即使没注入也照样能拦截，只是界面不会自动弹窗。
static APP_HANDLE: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 当前授权状态。
///
/// 目录未注入（setup 失败）时按"试用中、满额天数"处理 —— 失败方向刻意选**放行**：
/// 一个取不到的目录不该变成一次锁死。
fn current_license() -> crate::license::Status {
    let Some(dir) = LICENSE_DIR.get() else {
        return crate::license::Status::Trialing { days_left: crate::license::trial_days() };
    };
    // MAS：内购解锁优先于试用计时。缓存由 setup 预热、购买/恢复后刷新。
    if crate::license::channel() == "mas" && crate::license::mas_unlocked() {
        return crate::license::Status::Licensed { product: "MAS".to_string() };
    }
    let now = now_secs();
/* 试用起点双写（AppData + 副存储）并按机器指纹判定，
       见 trial.rs 的模块说明。app_key 用 bundle identifier ——
       家族内唯一，避免两个产品的副存储互相覆盖。 */
    let started = crate::trial::ensure_started(
        dir,
        crate::APP_KEY,
        now,
        &crate::trial::machine_fingerprint(),
    );
    // 只认本单品与全家桶的回执：别人的回执即使验签通过，也不是本应用的授权。
    // MAS 不读回执：该渠道的授权只来自 StoreKit。
    let receipt = if crate::license::channel() == "mas" {
        None
    } else {
        crate::license::read_valid_receipt(dir, crate::license::PUBLIC_KEY_B64)
            .filter(crate::license::accepts)
    };
    crate::license::status_from(Some(started), receipt.as_ref(), now)
}

/// 写操作的统一闸门。
///
/// 在**命令层**拦，而不是在每个界面路径上判断：界面路径会随功能增长而增加，漏掉一条
/// 就是一道缝；命令层是所有写操作的必经之路。Pic2WebP 的写命令只有 start_convert，
/// 读操作（缩略图、体积探测、目录判断）一律不拦。
///
/// 错误码固定为 `LICENSE_EXPIRED`，前端凭它弹购买/激活框。
fn ensure_write_allowed() -> Result<(), String> {
    if current_license().allows_write(crate::license::enforced()) {
        return Ok(());
    }
    // 让界面主动知道"被拦下了"，而不是在每个动作的 catch 里各判一次错误码 ——
    // 那种写法漏掉一处，用户看到的就只是一个没有解释的失败。
    if let Some(app) = APP_HANDLE.get() {
        let _ = app.emit("license-expired", ());
    }
    { rocktier_core::diagnostics::record_error("LICENSE_EXPIRED", "write blocked by licence gate"); Err("LICENSE_EXPIRED".to_string()) }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseInfo {
    /// `trial` / `expired` / `licensed`。
    pub status: String,
    /// 仅 `trial` 时有意义。
    pub days_left: i64,
    /// 仅 `licensed` 时有值（`WP` 单品 / `FL` 全家桶）。
    pub product: Option<String>,
    /// 仅 `licensed` 时有值：回执里的交易号（吊销复检的凭据）。
    pub txn: Option<String>,
    /// 当前是否真的会拦截写操作（渠道 + 公钥 + 总开关三者决定）。
    pub enforcing: bool,
    /// `direct`（官网直链）/ `store`（微软商店）。
    pub channel: String,
    /// 本构建是否已配置验签公钥。
    ///
    /// 没配置时**任何人都激活不了**（回执必然验不过）。界面据此如实说明，而不是
    /// 拿"激活码未被接受"去搪塞一位已经付过钱的用户。
    pub activation_configured: bool,
}

/// 回执里的交易号（吊销复检用）。无有效回执时为 None。
///
/// 与 `current_license` 同一道 accepts 过滤：别人的回执即使验签通过也不是本应用的
/// 授权，其交易号不该拿去 revalidate（B3：绕开 store_receipt 落盘的手工放置场景）。
fn receipt_txn() -> Option<String> {
    let dir = LICENSE_DIR.get()?;
    crate::license::read_valid_receipt(dir, crate::license::PUBLIC_KEY_B64)
        .filter(crate::license::accepts)
        .map(|r| r.txn)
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

/// 供界面展示：剩余试用天数 / 是否已激活 / 当前渠道。
///
/// ⚠️ 不能加 `pub`：Pic2WebP 的命令都定义在 crate 根（lib.rs），而 `#[tauri::command]` 对
/// `pub` 命令会生成 `#[macro_export]`，宏被提升到 crate 根后与本地定义同名冲突
/// （E0255，MD 模板验证发现的坑）。
#[tauri::command]
async fn license_status() -> Result<LicenseInfo, String> {
    Ok(license_info())
}

/// 商店版（macOS 沙箱）首次启动的默认输出目录：`~/Pictures/Rocktier Pic2WebP`。
///
/// 沙箱只授权用户显式选中的对象，拖进来的文件写不回其父目录；图片类应用的通行
/// 做法是给一个应用自有的落点（需 `com.apple.security.assets.pictures.read-write`）。
/// 直链版返回 None，维持「与源文件同目录」；Windows 商店包是完整信任，也不改。
#[tauri::command]
fn store_default_output_dir(app: AppHandle) -> Option<String> {
    if !(cfg!(target_os = "macos") && crate::license::channel() == "store") {
        return None;
    }
    let dir = app.path().picture_dir().ok()?.join("Rocktier Pic2WebP");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.to_string_lossy().to_string())
}

/// 本机指纹，供前端在**激活时**上报给服务端做设备计数。
///
/// 为什么单独开一个命令而不是让前端自己算：指纹要读注册表 / ioreg，
/// 只有 Rust 侧做得到；且**试用与激活必须用同一个指纹** ——
/// 用两套标识会出现「A 说没试过、B 说试过」这种自相矛盾。
///
/// 取不到时返回空串：服务端据此不计数也不拦激活（见
/// `rocktier.com/api/devices.js` 的模块说明）。
#[tauri::command]
fn report_machine_fingerprint() -> String {
    crate::trial::machine_fingerprint()
}

/// 保存服务端签出的回执并立即验签。
///
/// 联网换回执的那一步在**前端**做（`fetch` 到 rocktier.com/api/activate），
/// 为的是不引入 HTTP 客户端依赖；但**验签与落盘必须在这里** —— 前端拿到的只是一段
/// 待验的字符串，能证明它有效与否的只有公钥。
/// 清除本地回执（吊销复检判定 revoked 时由前端调用）。
/// 之后 license_status 回到 trial/expired，写闸门按状态拦截。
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

#[tauri::command]
async fn store_receipt(signed: String) -> Result<LicenseInfo, String> {
    let dir = LICENSE_DIR
        .get()
        .ok_or_else(|| "no app data directory".to_string())?;
    let trimmed = signed.trim();
    let receipt = crate::license::verify_receipt(trimmed, crate::license::PUBLIC_KEY_B64)?;

    // 其它单品的码虽然签名有效，但**不属于**本应用 —— 而且不要落盘：落下去以后
    // 会被当成有效回执读回来，等于自己给自己开后门。
    if !crate::license::accepts(&receipt) {
        return Err("LICENSE_WRONG_PRODUCT".to_string());
    }

    crate::license::save_receipt(dir, trimmed)?;
    Ok(license_info())
}

/// MAS：发起内购（系统购买面板）。错误码供前端区分取消 / 等待批准 / 失败。
#[tauri::command]
async fn mas_purchase() -> Result<LicenseInfo, String> {
    let pid = crate::license::MAS_PRODUCT_ID;
    let outcome = tauri::async_runtime::spawn_blocking(move || rocktier_storekit::purchase(pid))
        .await
        .map_err(|e| e.to_string())??;
    match outcome {
        rocktier_storekit::PurchaseOutcome::Purchased => {
            let pid = crate::license::MAS_PRODUCT_ID;
            let _ =
                tauri::async_runtime::spawn_blocking(move || rocktier_storekit::refresh(pid)).await;
            Ok(license_info())
        }
        rocktier_storekit::PurchaseOutcome::Cancelled => Err("PURCHASE_CANCELLED".to_string()),
        rocktier_storekit::PurchaseOutcome::Pending => Err("PURCHASE_PENDING".to_string()),
    }
}

/// MAS：恢复购买（换机 / 重装后重新同步 entitlements）。
#[tauri::command]
async fn mas_restore() -> Result<LicenseInfo, String> {
    tauri::async_runtime::spawn_blocking(rocktier_storekit::restore)
        .await
        .map_err(|e| e.to_string())??;
    let pid = crate::license::MAS_PRODUCT_ID;
    let _ = tauri::async_runtime::spawn_blocking(move || rocktier_storekit::refresh(pid)).await;
    Ok(license_info())
}

// ─── Data types ─────────────────────────────────────────────────────

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ConvertRequest {
    pub files: Vec<String>,
    pub quality: i32,
    pub recursive: bool,
    pub delete_source: bool,
    pub output_dir: Option<String>,
    pub naming_mode: String,
    // ── New fields (v1.6.0) ──
    #[serde(default)]
    pub lossless: bool,
    #[serde(default)]
    pub strip_exif: bool,
    #[serde(default)]
    pub preserve_structure: bool,
    #[serde(default)]
    pub resize_enabled: bool,
    #[serde(default)]
    pub resize_width: Option<u32>,
    #[serde(default)]
    pub resize_height: Option<u32>,
    #[serde(default = "default_resize_mode")]
    pub resize_mode: String, // "fit" | "fill" | "shrink"
    // Base dir for preserve_structure (the root input dir)
    #[serde(default)]
    pub base_dir: Option<String>,
    // ── v1.11.0：输出格式 ──
    // "webp"（默认）| "avif"。缺省走 webp：老前端、老脚本、老请求体都不带这个字段，
    // 少一个字段就变成 avif 是绝对不能发生的事。
    #[serde(default = "default_output_format")]
    pub output_format: String,
    /// 响应式多宽：除主产物外额外输出 800w / 1200w（仅当原图更宽时）。
    #[serde(default)]
    pub responsive: bool,
}

fn default_output_format() -> String { "webp".into() }

/// 导出失败清单（纯文本）。**故意不过授权闸门**。
///
/// 闸门管的是「产出」，这是一份排障数据：把「为什么没转成」扣在付费墙后面，
/// 等于让试用到期的用户连报告问题的凭据都没有。真正产出（.webp）才归闸门管。
/// 写盘仍走 write_atomically —— 半截文件与半截清单一样没法用。
#[tauri::command]
fn export_failed_list(path: String, content: String) -> Result<(), String> {
    write_atomically(&path, content.as_bytes()).map_err(|e| format!("write_fail:{}", e))
}

/// 输出扩展名。**唯一判定点**：`"avif"` 之外的一切（含空串、未知值）都按 webp 处理，
/// 因为 `ConvertRequest::default()` 的 `output_format` 是空串（derive 的 Default 不认
/// serde 默认值），单测里 `..Default::default()` 构造的请求必须仍然产出 webp。
fn output_ext(request: &ConvertRequest) -> &'static str {
    if request.output_format.eq_ignore_ascii_case("avif") { "avif" } else { "webp" }
}

fn default_resize_mode() -> String { "fit".into() }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileProgress {
    pub file: String,
    pub status: String,
    pub message: String,
    pub saved_bytes: i64,
    pub saved_pct: i32,
    #[serde(default)]
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConvertResult {
    pub success_count: u32,
    pub skip_count: u32,
    pub fail_count: u32,
    pub total_original: i64,
    pub total_converted: i64,
    pub saved: i64,
    pub saved_pct: i32,
}

// ─── App state ──────────────────────────────────────────────────────

pub struct AppState {
    pub is_converting: Mutex<bool>,
    pub tool_paths: HashMap<String, Option<String>>,
    pub cancel_flag: Arc<AtomicBool>,
    pub should_close: Arc<AtomicBool>,
}

// ─── Tool resolution ────────────────────────────────────────────────

fn tool_exe_name(name: &str) -> String {
    if cfg!(target_os = "windows") {
        format!("{}.exe", name)
    } else {
        name.to_string()
    }
}

fn resolve_tools(app: &AppHandle) -> HashMap<String, Option<String>> {
    let tool_names = ["ffmpeg"];
    let mut map = HashMap::new();
    let mut search_dirs: Vec<PathBuf> = Vec::new();

    if let Ok(res_dir) = app.path().resource_dir() {
        search_dirs.push(res_dir.clone());
        search_dirs.push(res_dir.join("tools"));
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(parent) = exe.parent()
    {
        search_dirs.push(parent.join("tools"));
    }

    let homebrew_paths = if cfg!(target_os = "macos") {
        vec![
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ]
    } else {
        vec![]
    };

    for name in &tool_names {
        let exe_name = tool_exe_name(name);
        let mut found: Option<String> = None;

        for dir in &search_dirs {
            let candidate = dir.join(&exe_name);
            if candidate.exists() {
                found = Some(candidate.to_string_lossy().to_string());
                break;
            }
        }
        if found.is_none() {
            for dir in &homebrew_paths {
                let candidate = dir.join(&exe_name);
                if candidate.exists() {
                    found = Some(candidate.to_string_lossy().to_string());
                    break;
                }
            }
        }
        if found.is_none() {
            found = which::which(name)
                .ok()
                .map(|p| p.to_string_lossy().to_string());
        }
        map.insert(name.to_string(), found);
    }
    map
}

// ─── Commands ───────────────────────────────────────────────────────

#[tauri::command]
fn cancel_convert(state: State<AppState>) -> Result<(), String> {
    state.cancel_flag.store(true, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
fn force_close(state: State<AppState>, app: AppHandle) -> Result<(), String> {
    state.cancel_flag.store(true, Ordering::Relaxed);
    state.should_close.store(true, Ordering::Relaxed);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.close();
    }
    Ok(())
}

#[tauri::command]
fn get_file_size(path: String) -> Result<u64, String> {
    std::fs::metadata(&path)
        .map(|m| m.len())
        .map_err(|e| e.to_string())
}

/// Free space (bytes) of the volume holding `path`.
///
/// The whole batch lands on one volume, so a pre-flight check here turns a
/// run of per-file `write_fail`s into one honest yes/no before any image is
/// touched.  `path` need not exist yet (the output dir may still have to be
/// created) — we walk up to the first existing ancestor and probe that.
#[tauri::command]
fn check_disk_space(path: String) -> Result<u64, String> {
    let mut probe = Path::new(&path).to_path_buf();
    while !probe.exists() {
        match probe.parent() {
            Some(p) if !p.as_os_str().is_empty() => probe = p.to_path_buf(),
            _ => return Err("path does not exist".into()),
        }
    }
    // is_dir() follows symlinks; a dir is a fine probe point either way.
    if !probe.is_dir()
        && let Some(p) = probe.parent()
    {
        probe = p.to_path_buf();
    }
    fs2::available_space(&probe).map_err(|e| e.to_string())
}

#[tauri::command]
fn is_dir(path: String) -> Result<bool, String> {
    Ok(Path::new(&path).is_dir())
}

/// 打开外链，白名单限于 rocktier.com 与 mailto（家族统一做法）。
///
/// 前端 `src/updates.js` 的 `openUrl()` 一直在调 `invoke("open_url", …)`，
/// 但这个命令从未定义、也没注册进 handler —— 「检查更新」弹窗里的下载按钮
/// 在桌面端点了没反应，失败被 `.catch(() => {})` 吞掉。
///
/// 解析 host 而不是比字符串前缀：前缀检查会放过
/// `https://rocktier.com.evil.tld/`，也会误拒 `https://rocktier.com`（无尾斜杠）。
#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    let allowed = if url.starts_with("mailto:") {
        true
    } else if let Some(rest) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
    {
        let host = rest.split(['/', '?', '#']).next().unwrap_or("");
        host == "rocktier.com"
            || host == "www.rocktier.com"
            // 更新弹窗 → 家族 Releases 页；限定本组织路径，
            // 免得变成「能打开任意 github.com 地址」。
            || rest.starts_with("github.com/Rocktier/")
    } else {
        false
    };
    if !allowed {
        return Err(format!("URL not allowed: {url}"));
    }
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

/// Open the output folder in Finder/Explorer.
///
/// 与 `open_url` 分开而不是复用：那条有 host 白名单，只放行 rocktier.com
/// 与 mailto，本地路径过不去；而「转换完了去哪找文件」是批量转换绕不开的
/// 一步 —— 底栏的路径按钮是**选**目录，不是打开它。
#[tauri::command]
fn open_dir(app: AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

/// Generate a base64 thumbnail for a file
#[tauri::command]
fn generate_thumbnail(path: String, size: Option<u32>) -> Result<String, String> {
    let sz = size.unwrap_or(48);
    // 这条路一直是裸 decode()（见 tests/formats.test.mjs 的例外说明）：48×48 的
    // 方块不需要 EXIF 方向。但 HEIC 连解码器都没有 —— 不分流的话，列表里 HEIC
    // 那几行会永远停在占位图，而文件本身其实转得动。
    let img = if is_heic_source(Path::new(&path)) {
        decode_heic(Path::new(&path))?
    } else {
        ImageReader::open(&path)
            .map_err(|e| format!("open_fail:{}", e))?
            .with_guessed_format()
            .map_err(|e| format!("format_fail:{}", e))?
            .decode()
            .map_err(|e| format!("decode_fail:{}", e))?
    };
    let thumb = img.resize(sz, sz, image::imageops::FilterType::Lanczos3);
    let mut buf = Cursor::new(Vec::new());
    thumb.write_to(&mut buf, image::ImageFormat::WebP)
        .map_err(|e| format!("encode_fail:{}", e))?;
    let base64 = base64::engine::general_purpose::STANDARD.encode(buf.into_inner());
    Ok(format!("data:image/webp;base64,{}", base64))
}

/// Helper: unlock is_converting and return an Err with the given message.
macro_rules! bail_and_unlock {
    ($guard:expr, $msg:expr) => {{
        *$guard = false;
        drop($guard);
        return Err(($msg).into());
    }};
}

// ─── Image processing helpers ───────────────────────────────────────

/// Apply resize to a DynamicImage
fn apply_resize(img: image::DynamicImage, req: &ConvertRequest) -> image::DynamicImage {
    if !req.resize_enabled {
        return img;
    }
    let (w, h) = (img.width(), img.height());
    let target_w = req.resize_width.unwrap_or(0);
    let target_h = req.resize_height.unwrap_or(0);
    if target_w == 0 && target_h == 0 {
        return img;
    }
    let filter = image::imageops::FilterType::Lanczos3;
    match req.resize_mode.as_str() {
        "shrink" => {
            // Only shrink, never enlarge
            let scale_w = if target_w > 0 { target_w as f64 / w as f64 } else { 1.0 };
            let scale_h = if target_h > 0 { target_h as f64 / h as f64 } else { 1.0 };
            let scale = scale_w.min(scale_h);
            if scale >= 1.0 {
                return img;
            }
            img.resize_exact(
                (w as f64 * scale) as u32,
                (h as f64 * scale) as u32,
                filter,
            )
        }
        "fill" => {
            // Fill exactly target dimensions (may distort aspect ratio).
            // 只给了一边时无法"填满"，按给定边等比缩放——旧行为是原样返回，
            // 用户以为设了尺寸其实什么都没发生。
            if target_w > 0 && target_h > 0 {
                img.resize_exact(target_w, target_h, filter)
            } else if target_w > 0 {
                img.resize(target_w, u32::MAX, filter)
            } else {
                img.resize(u32::MAX, target_h, filter)
            }
        }
        _ => {
            // "fit" — fit within target dimensions preserving aspect ratio
            if target_w > 0 && target_h > 0 {
                img.resize(target_w, target_h, filter)
            } else if target_w > 0 {
                img.resize(target_w, u32::MAX, filter)
            } else if target_h > 0 {
                img.resize(u32::MAX, target_h, filter)
            } else {
                img
            }
        }
    }
}

/// Encode image to WebP with given quality (or lossless)
fn encode_webp(img: &image::DynamicImage, quality: i32, lossless: bool) -> Result<Vec<u8>, String> {
    let (w, h) = (img.width(), img.height());
    if img.color().has_alpha() {
        let rgba = img.to_rgba8();
        let enc = webp::Encoder::from_rgba(rgba.as_raw(), w, h);
        if lossless { Ok(enc.encode_lossless().to_vec()) }
        else { enc.encode_simple(false, quality as f32).map(|m| m.to_vec()).map_err(|e| format!("encode_fail:{:?}", e)) }
    } else {
        let rgb = img.to_rgb8();
        let enc = webp::Encoder::from_rgb(rgb.as_raw(), w, h);
        if lossless { Ok(enc.encode_lossless().to_vec()) }
        else { enc.encode_simple(false, quality as f32).map(|m| m.to_vec()).map_err(|e| format!("encode_fail:{:?}", e)) }
    }
}

/// 单张像素上限。解码后是一张 RGBA8 位图，占用 = 像素 × 4 字节：
/// 1.5 亿像素 ≈ 600 MB，加上缩放后的新图和编码缓冲，峰值约 1.8 GB。
///
/// 这个数能开到这么大，前提是**转换是串行的**（`run_conversion` 里
/// `for src_path in all_files.iter()`，一张转完才开下一张），所以内存峰值
/// 就是单张峰值，不存在多张叠加。若哪天改成并行，这个常量必须跟着除并发数。
///
/// 2026-12-02 从 25_000_000 提到 1.5 亿：原值成立的理由是「100 MB 位图在 8 GB
/// 机器上要留余量」，但漏算了串行这件事，是个过度保守的数字。代价是一张
/// iPhone 48MP（8064×6048 ≈ 4877 万）直接判超限，报 `too_large` 拒掉——
/// 而实测 48MP 峰值只有 ~560 MB，完全跑得动。
/// 另有一道独立的闸：`file_size > 100 MB` 按体积先拦，两道闸互补而非重复。
const MAX_PIXELS: u64 = 150_000_000;

/// AVIF 编码走 ravif（纯 Rust 的 AV1 编码器，底层 rav1e），不引 C 工具链 ——
/// 商店沙盒构建（MAS / MSIX）与直发用同一条路径。
///
/// 速度档定 6：ravif 的取值是 1..=10，越小压缩越狠但也越慢。转换工具是批处理，
/// 一张 2000 万像素的图在 4 档要几十秒，用户会以为卡死；6 档是本机样本上
/// 「体积差几个百分点、耗时砍一半以上」的折中。
const AVIF_SPEED: u8 = 6;

/// ravif 没有暴露 AV1 的无损档，所以 AVIF 下 `lossless` 被忽略（前端会把这一项置灰）。
/// quality 超出 1..=100 会让 ravif panic —— 这里先夹一次，绝不让用户的选择把进程带走。
fn encode_avif(img: &image::DynamicImage, quality: i32) -> Result<Vec<u8>, String> {
    use rgb::FromSlice as _;
    let (w, h) = (img.width() as usize, img.height() as usize);
    let enc = ravif::Encoder::new()
        .with_quality(quality.clamp(1, 100) as f32)
        .with_speed(AVIF_SPEED);
    let encoded = if img.color().has_alpha() {
        let rgba = img.to_rgba8();
        enc.encode_rgba(imgref::Img::new(rgba.as_raw().as_rgba(), w, h))
    } else {
        let rgb = img.to_rgb8();
        enc.encode_rgb(imgref::Img::new(rgb.as_raw().as_rgb(), w, h))
    };
    encoded.map(|e| e.avif_file).map_err(|e| format!("encode_fail:{}", e))
}

/// 按输出格式选编码器。扩展名是唯一开关，调用方不用各自判断。
fn encode_output(img: &image::DynamicImage, quality: i32, lossless: bool, ext: &str) -> Result<Vec<u8>, String> {
    if ext == "avif" { encode_avif(img, quality) } else { encode_webp(img, quality, lossless) }
}

/// 解码并按 EXIF 方向转正。**图形界面与命令行必须走这一个入口。**
///
/// image crate 不会自动应用 EXIF Orientation：iPhone 竖拍导出的 JPEG，像素本身
/// 是横的，方向只写在 EXIF 里（tag 274）。不转的话出来的图全是躺的。
///
/// P0-21 修过一次，但**只修了图形界面那条路** —— 命令行走自己的 `decode()`，
/// 照样躺。后果是同一张图，界面里是正的、脚本跑出来是躺的，而两边都"成功"。
/// 2026-11-26 在 Windows 上用 ori5/6/7/8 四张样张实测：命令行 4/4 全躺。
///
/// 判据见 `tests/formats.test.mjs` 的「命令行与图形界面必须走同一个解码入口」。
///
/// 注意：image 0.25.5 的 ImageReader 没有 orientation() 方法（该方法 0.25.6+ 才有），
/// 所以经由 into_decoder() 的 ImageDecoder trait 方法读取
/// （无 EXIF 的格式返回默认 NoTransforms），再用 apply_orientation 校正。
fn decode_oriented<R>(reader: ImageReader<R>) -> Result<image::DynamicImage, image::ImageError>
where
    R: std::io::BufRead + std::io::Seek,
{
    let mut decoder = reader.into_decoder()?;
    let orientation = image::ImageDecoder::orientation(&mut decoder)
        .unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = image::DynamicImage::from_decoder(decoder)?;
    img.apply_orientation(orientation);
    Ok(img)
}

// ─── HEIC / HEIF ─────────────────────────────────────────────────────

/// ISO-BMFF 里 `ftyp` 的 brand —— 决定这是不是一个 HEIF 系文件。
///
/// 只收静态 HEIF/HEIC 这一族，**不收 `avif`**：AVIF 是输出侧的事（ravif），
/// 混进来会让 `.avif` 输入莫名其妙被送进 ImageIO，和 `SUPPORTED_EXTS` 对不上。
const HEIF_BRANDS: [&str; 10] = [
    "heic", "heix", "heim", "heis", "hevc", //
    "hevx", "hevm", "hevs", "mif1", "msf1",
];

fn is_heic_ext(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("heic") | Some("heif")
    )
}

/// 扩展名或魔数任一命中就按 HEIC 处理。
///
/// 两条都得看：iPhone 导出的文件经常被改名成 `.jpg`（微信「另存为」的经典产物），
/// 只看扩展名会把它丢给 image crate，最后报一句看不懂的错；反过来只看魔数，
/// 头部被截断的文件就漏判了。
fn is_heic_source(path: &Path) -> bool {
    if is_heic_ext(path) {
        return true;
    }
    use std::io::Read as _;
    let mut head = [0u8; 12];
    if std::fs::File::open(path)
        .and_then(|mut f| f.read_exact(&mut head))
        .is_err()
    {
        return false;
    }
    // 比较的是切片本身而不是它的引用：clippy 的 op_ref 会把
    // `&a[..] == &b[..]` 判成「多取了两层引用」并让 CI 红。
    head[4..8] == b"ftyp"[..] && HEIF_BRANDS.iter().any(|b| head[8..12] == b.as_bytes()[..])
}

/// HEIC 解码入口：macOS 走系统 ImageIO，其余平台给一条明确的「不支持」。
///
/// 不引 libheif 的理由与 AVIF 输出同一条 —— 不碰 C 工具链，否则 MSIX 与 MAS
/// 的构建链要额外背一个第三方 dylib，签名与沙盒都得跟着改。
fn decode_heic(path: &Path) -> Result<image::DynamicImage, String> {
    #[cfg(target_os = "macos")]
    {
        macos_heic::decode(path)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("heic_unsupported_platform".to_string())
    }
}

/// ImageIO / CoreGraphics 的最小绑定 —— 只干一件事：把 HEIC 解成 RGBA8 位图。
///
/// 为什么不用 `CGImageSourceCreateImageAtIndex` 直接读像素：它吐出来的像素格式
/// 跟着源文件走（10-bit、YCbCr、带 alpha……），逐种适配比重新画一遍还长。
/// 这里固定画进一个 RGBA8 的 CGBitmapContext，像素布局只有一种。
#[cfg(target_os = "macos")]
mod macos_heic {
    use core_foundation::base::TCFType;
    use core_foundation::boolean::CFBoolean;
    use core_foundation::dictionary::CFDictionary;
    use core_foundation::string::CFString;
    use core_foundation::url::CFURL;
    use core_foundation_sys::base::{CFRelease, CFTypeRef};
    use std::ffi::c_void;
    use std::path::Path;
    use std::ptr;

    type CGImageSourceRef = *const c_void;
    type CGImageRef = *const c_void;
    type CGContextRef = *mut c_void;
    type CGColorSpaceRef = *const c_void;

    // 这三个结构体只构造、不读字段（整块直接交给 CGContextDrawImage），
    // rustc 的 dead_code 看不出这一点，而 CI 带着 -D warnings 跑。
    #[allow(dead_code)]
    #[repr(C)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[allow(dead_code)]
    #[repr(C)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    #[allow(dead_code)]
    #[repr(C)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    #[link(name = "ImageIO", kind = "framework")]
    unsafe extern "C" {
        fn CGImageSourceCreateWithURL(url: CFTypeRef, options: CFTypeRef) -> CGImageSourceRef;
        fn CGImageSourceCreateThumbnailAtIndex(
            src: CGImageSourceRef,
            index: usize,
            options: CFTypeRef,
        ) -> CGImageRef;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGImageGetWidth(img: CGImageRef) -> usize;
        fn CGImageGetHeight(img: CGImageRef) -> usize;
        fn CGImageRelease(img: CGImageRef);
        fn CGColorSpaceCreateDeviceRGB() -> CGColorSpaceRef;
        fn CGColorSpaceRelease(space: CGColorSpaceRef);
        fn CGBitmapContextCreate(
            data: *mut c_void,
            width: usize,
            height: usize,
            bits_per_component: usize,
            bytes_per_row: usize,
            space: CGColorSpaceRef,
            bitmap_info: u32,
        ) -> CGContextRef;
        fn CGBitmapContextGetData(ctx: CGContextRef) -> *mut c_void;
        fn CGContextDrawImage(ctx: CGContextRef, rect: CGRect, image: CGImageRef);
        fn CGContextRelease(ctx: CGContextRef);
    }

    /// `kCGImageAlphaPremultipliedLast` —— RGBA 顺序、alpha 预乘。
    ///
    /// 不用 `kCGImageAlphaNoneSkipLast`：那个把 alpha 字节留在原地不管，
    /// 未初始化的垃圾值会让转出来的 webp 出现半透明，而且只在某些图上看得出。
    const ALPHA_PREMULTIPLIED_LAST: u32 = 1;

    pub fn decode(path: &Path) -> Result<image::DynamicImage, String> {
        let url = CFURL::from_path(path, false).ok_or_else(|| "heic_open_fail".to_string())?;
        unsafe {
            let src = CGImageSourceCreateWithURL(url.as_CFTypeRef(), ptr::null());
            if src.is_null() {
                return Err("heic_open_fail".to_string());
            }
            // 借用「缩略图」这条 API 只为了一件事：`WithTransform` 会把 EXIF 方向
            // 直接烧进像素。不给 MaxPixelSize 就按原尺寸生成，不是真的缩略图。
            // 走 CreateImageAtIndex 的话方向要自己从 properties 读出来再 apply，
            // 那段 CFDictionary 取值比这里长一倍，而且读错就是整批横躺（P0-21）。
            let options = CFDictionary::from_CFType_pairs(&[
                (
                    CFString::new("kCGImageSourceCreateThumbnailFromImageAlways"),
                    CFBoolean::true_value().as_CFType(),
                ),
                (
                    CFString::new("kCGImageSourceCreateThumbnailWithTransform"),
                    CFBoolean::true_value().as_CFType(),
                ),
            ]);
            let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, options.as_CFTypeRef());
            CFRelease(src);
            if cg.is_null() {
                return Err("heic_decode_fail".to_string());
            }

            let width = CGImageGetWidth(cg);
            let height = CGImageGetHeight(cg);
            if width == 0 || height == 0 {
                CGImageRelease(cg);
                return Err("heic_decode_fail".to_string());
            }
            if width as u64 * height as u64 > crate::MAX_PIXELS {
                CGImageRelease(cg);
                return Err(format!("too_large:{}x{}", width, height));
            }

            let space = CGColorSpaceCreateDeviceRGB();
            let bytes_per_row = width * 4;
            // data 传 null：让 CoreGraphics 自己分配。这块内存在 context 释放时
            // 一起没掉，所以下面必须先拷出来，绝不能让 slice 活过 Release。
            let ctx = CGBitmapContextCreate(
                ptr::null_mut(),
                width,
                height,
                8,
                bytes_per_row,
                space,
                ALPHA_PREMULTIPLIED_LAST,
            );
            if ctx.is_null() {
                CGColorSpaceRelease(space);
                CGImageRelease(cg);
                return Err("heic_decode_fail".to_string());
            }

            CGContextDrawImage(
                ctx,
                CGRect {
                    origin: CGPoint { x: 0.0, y: 0.0 },
                    size: CGSize {
                        width: width as f64,
                        height: height as f64,
                    },
                },
                cg,
            );
            let data = CGBitmapContextGetData(ctx);
            let pixels = if data.is_null() {
                None
            } else {
                Some(
                    std::slice::from_raw_parts(data as *const u8, bytes_per_row * height).to_vec(),
                )
            };

            CGContextRelease(ctx);
            CGColorSpaceRelease(space);
            CGImageRelease(cg);

            let pixels = pixels.ok_or_else(|| "heic_decode_fail".to_string())?;
            image::RgbaImage::from_raw(width as u32, height as u32, pixels)
                .map(image::DynamicImage::ImageRgba8)
                .ok_or_else(|| "heic_decode_fail".to_string())
        }
    }
}

// ─── File collection helper ──────────────────────────────────────────

fn collect_convert_files(request: &ConvertRequest) -> Vec<String> {
    /* 用全家族唯一那张表，别再在这里抄一份 —— 抄漏 .tif 时文件会进列表却不转换。 */
    let supported = SUPPORTED_EXTS;
    let mut files = Vec::new();
    for file in &request.files {
        let path = Path::new(file);
        if !path.exists() { continue; }
        if path.is_dir() && request.recursive {
            for entry in walkdir::WalkDir::new(path)
                .follow_links(false).into_iter().filter_map(|e| e.ok())
                .filter(|e| e.file_type().is_file())
            {
                let ext = entry.path().extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
                if supported.contains(&ext.as_str()) {
                    files.push(entry.path().to_string_lossy().to_string());
                }
            }
        } else if path.is_file() {
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
            if supported.contains(&ext.as_str()) {
                files.push(file.clone());
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    files.retain(|f| seen.insert(f.clone()));
    files
}

// ─── Single-file conversion ──────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
/// 写响应式附加宽度：只缩小不放大；主产物已落盘，附加产物写失败只记诊断、不回滚主产物。
fn write_responsive_variants(img: &image::DynamicImage, output_str: &str, request: &ConvertRequest, quality: i32) {
    if !request.responsive {
        return;
    }
    let out_ext = output_ext(request);
    if out_ext != "webp" && out_ext != "avif" {
        return;
    }
    let base = Path::new(output_str);
    let stem = base.file_stem().and_then(|s| s.to_str()).unwrap_or("image");
    let parent = base.parent().unwrap_or(Path::new(""));
    for width in [800u32, 1200u32] {
        if img.width() <= width {
            continue;
        }
        let ratio = width as f64 / img.width() as f64;
        let height = ((img.height() as f64 * ratio).round() as u32).max(1);
        let resized = img.resize_exact(width, height, image::imageops::FilterType::Lanczos3);
        let Ok(bytes) = encode_output(&resized, quality, request.lossless, out_ext) else {
            rocktier_core::diagnostics::record_error("PW_RESPONSIVE_FAILED", "responsive variant encode failed");
            continue;
        };
        let variant = parent.join(format!("{stem}-{width}w.{out_ext}"));
        if write_atomically(&variant.to_string_lossy(), &bytes).is_err() {
            rocktier_core::diagnostics::record_error("PW_RESPONSIVE_FAILED", "responsive variant write failed");
        }
    }
}

// 单文件转换要同时带上批次上下文（request/stats/used_outputs）、取消标志与
// 运行时探测结果，参数多是调用形态本身决定的，拆结构体只会把一次调用拆成两处构造。
#[allow(clippy::too_many_arguments)]
fn convert_single_file(
    src_path: &str,
    request: &ConvertRequest,
    stats: &mut ConvertResult,
    used_outputs: &mut std::collections::HashSet<String>,
    app_handle: &AppHandle,
    cancel_flag: &Arc<AtomicBool>,
    ffmpeg: &Option<String>,
    quality: i32,
) {
    // 取消必须单文件内也生效：只在批次间隙检查标志的话，一张 100MB /
    // 25M 像素大图的解码+编码要好几分钟，那段时间里点取消毫无反应。
    if cancel_flag.load(Ordering::Relaxed) { return; }

    let path = Path::new(src_path);
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let parent = path.parent().unwrap_or(Path::new(""));
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("output");

    // ── GIF: use ffmpeg for animated WebP ──
    // 只在产出 webp 时走这条：ffmpeg 的 libwebp 能保住动画，AVIF 不支持动图，
    // 落到下面的静态分支取首帧，比「假装转了动图、其实只有一帧」诚实。
    if ext == "gif" && output_ext(request) == "webp" {
        if let Some(ff) = ffmpeg {
            emit_progress(app_handle, src_path, "converting", "converting", 0, 0);
            let out_name = build_output_name(stem, "webp", &request.naming_mode, quality);
            let out_path = dedup_output_path(build_output_path(&out_name, request, parent, src_path), used_outputs);
            let out_str = out_path.to_string_lossy().to_string();

            let original_size = std::fs::metadata(src_path).map(|m| m.len() as i64).unwrap_or(0);

            let mut cmd = Command::new(ff);
            rocktier_core::no_window(&mut cmd);
            cmd.arg("-y").arg("-i").arg(src_path)
                .arg("-c:v").arg("libwebp")
                .arg("-lossless").arg(if request.lossless { "1" } else { "0" })
                .arg("-q:v").arg(quality.to_string())
                .arg("-loop").arg("0").arg(&out_str);
            let (code, _) = run_cmd_timeout(&mut cmd, 120, cancel_flag);
            if cancel_flag.load(Ordering::Relaxed) { return; }

            if code == 0 && std::path::Path::new(&out_str).exists() {
                let new_size = std::fs::metadata(&out_str).map(|m| m.len() as i64).unwrap_or(0);
                // 只在产出结果后才计入体积统计，失败文件不污染总节省
                stats.total_original += original_size;
                stats.total_converted += new_size;
                stats.success_count += 1;
                let saved = original_size - new_size;
                let pct = if original_size > 0 { (saved * 100 / original_size) as i32 } else { 0 };
                emit_progress(app_handle, src_path, "done", &format!("saved:{}kb", new_size / 1024), saved, pct);
                if request.delete_source && !is_same_file(src_path, Path::new(&out_str)) {
                    // 与非 GIF 分支保持一致：删不掉要报，不能悄悄吞掉，
                    // 否则用户以为源文件已经没了，其实还在原地。
                    if let Err(e) = std::fs::remove_file(src_path) {
                        emit_progress(app_handle, src_path, "done", &format!("delete_fail:{}", e), saved, pct);
                    }
                }
            } else {
                stats.fail_count += 1;
                rocktier_core::diagnostics::record_error("PW_CONVERT_FAILED", "image conversion failed");
                emit_progress(app_handle, src_path, "failed", "gif_convert_fail", 0, 0);
            }
            let _ = app_handle.emit("convert-stats", stats.clone());
            return;
        } else {
            emit_progress(app_handle, src_path, "converting", "converting_no_anim", 0, 0);
        }
    }

    // ── Build output filename & path ──
    let out_ext = output_ext(request);
    let output_path = resolve_output_path(src_path, stem, request, parent, quality, used_outputs);
    let output_str = output_path.to_string_lossy().to_string();

    let work_path = Path::new(src_path).to_path_buf();
    let original_size = std::fs::metadata(src_path).map(|m| m.len() as i64).unwrap_or(0);

    // 「覆盖」模式 + `.webp` 输入时，输出路径解析出来就是源文件本身。那种情况下
    // 继续走就是拿用户的原始文件做一次不可逆的重编码（还可能是无损→有损），
    // 而且没有任何退路。在写盘之前直接跳过——旧代码只在写完之后才用
    // `same_as_source` 阻止删源，那时原件已经被覆盖了。
    // 非 overwrite 的撞名已在上面改名绕过，能走到这里的只剩 overwrite。
    if is_same_file(src_path, &output_path) {
        stats.skip_count += 1;
        stats.total_original += original_size;
        stats.total_converted += original_size;
        emit_progress(app_handle, src_path, "skipped", "skipped_same_file", 0, 0);
        let _ = app_handle.emit("convert-stats", stats.clone());
        return;
    }

    // ── Decode ──
    emit_progress(app_handle, src_path, "converting", "converting", 0, 0);

    let file_size = std::fs::metadata(src_path).map(|m| m.len()).unwrap_or(0);
    if file_size > 100_000_000 {
        // 过大被跳过：计入 skip，不计入体积统计，也不是失败。
        // 前缀与像素超限那条**必须分开**：两者都被前端渲染成一行提示，共用
        // `too_large:` 时体积超限会显示成「尺寸过大（120MB）」——量纲都对不上。
        stats.skip_count += 1;
        emit_progress(app_handle, src_path, "skipped", &format!("file_too_large:{}MB", file_size / 1_000_000), 0, 0);
        let _ = app_handle.emit("convert-stats", stats.clone());
        return;
    }
    // HEIC/HEIF：image crate 里没有这条解码器（Cargo.toml 的 features 也没开），
    // 只能走 macOS 系统 ImageIO。**必须先分流**：ImageReader 的嗅探器不认
    // ISO-BMFF 容器（`ftyp` box），`with_guessed_format` 会把它当未知格式，
    // 最后报一句用户完全看不懂的 `decode_fail:The image format could not be determined`。
    let src_is_heic = is_heic_source(&work_path);

    // HEIC 的真实尺寸要解码后才拿得到，这里先跳过预检 —— 解码分支里再兜一次 25MP。
    let dims = if src_is_heic {
        None
    } else {
        ImageReader::open(&work_path).ok().and_then(|r| r.into_dimensions().ok())
    };
    if let Some((w, h)) = dims
        && w as u64 * h as u64 > MAX_PIXELS
    {
            stats.skip_count += 1;
            emit_progress(app_handle, src_path, "skipped", &format!("too_large:{}x{}", w, h), 0, 0);
            let _ = app_handle.emit("convert-stats", stats.clone());
            return;
    }

    let mut img = if src_is_heic {
        match decode_heic(&work_path) {
            Ok(img) => img,
            Err(e) => {
                // 超限算「跳过」、坏文件算「失败」：两者统计口径不同，不能混计。
                let exceeded = e.starts_with("too_large:");
                if exceeded {
                    stats.skip_count += 1;
                } else {
                    stats.fail_count += 1;
                }
                emit_progress(app_handle, src_path, if exceeded { "skipped" } else { "failed" }, &e, 0, 0);
                let _ = app_handle.emit("convert-stats", stats.clone());
                return;
            }
        }
    } else {
        let reader = match ImageReader::open(&work_path)
            .map_err(|e| format!("open_fail:{}", e))
            .and_then(|r| r.with_guessed_format().map_err(|e| format!("open_fail:{}", e)))
        {
            Ok(r) => r,
            Err(e) => {
                stats.fail_count += 1;
                rocktier_core::diagnostics::record_error("PW_CONVERT_FAILED", "image conversion failed");
                emit_progress(app_handle, src_path, "failed", &e, 0, 0);
                let _ = app_handle.emit("convert-stats", stats.clone());
                return;
            }
        };

        // 扩展名与实际内容不符 —— 真实世界极常见（微信 / 网页「另存为」、各类导出
        // 工具都会产生），典型症状是「名为 .jpg 实为 PNG」，老版本按扩展名选解码器时
        // 会报 `Illegal start bytes:8950` 这种**用户完全看不懂**的十六进制错误。
        // 这里先把嗅探到的格式留档：万一后续解码仍失败（嗅探与解码器行为不一致、或
        // 文件损坏），用它给出一条**可操作**的提示而不是裸错误串。
        let sniffed_format = reader.format();

        /// 把扩展名映射到 image 的格式枚举，供 mismatch 文案使用。
        fn format_from_ext(ext: &str) -> Option<image::ImageFormat> {
            match ext.to_ascii_lowercase().as_str() {
                "jpg" | "jpeg" => Some(image::ImageFormat::Jpeg),
                "png" => Some(image::ImageFormat::Png),
                "webp" => Some(image::ImageFormat::WebP),
                "gif" => Some(image::ImageFormat::Gif),
                "bmp" => Some(image::ImageFormat::Bmp),
                "tif" | "tiff" => Some(image::ImageFormat::Tiff),
                _ => None,
            }
        }
        /// 格式枚举 → 稳定的短名（不用 Debug 的 `Jpeg`/`Png`，与前端词表对齐）。
        fn format_slug(f: image::ImageFormat) -> &'static str {
            match f {
                image::ImageFormat::Jpeg => "jpeg",
                image::ImageFormat::Png => "png",
                image::ImageFormat::WebP => "webp",
                image::ImageFormat::Gif => "gif",
                image::ImageFormat::Bmp => "bmp",
                image::ImageFormat::Tiff => "tiff",
                _ => "unknown",
            }
        }

        // 解码失败时决定用哪条文案：扩展名与内容不符时给可操作提示，否则给原始错误。
        let decode_error = |e: String| -> String {
            let ext = work_path
                .extension()
                .and_then(|x| x.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            // 嗅探优先；嗅探为 None 时退回按扩展名判断（文件可能连头都读不出来）
            let actual = sniffed_format.or_else(|| format_from_ext(&ext));
            match actual {
                Some(f) if format_from_ext(&ext).is_some_and(|x| x != f) => {
                    // 扩展名说 A、内容是 B —— 用户改个扩展名就能用，必须说清楚
                    format!(
                        "ext_mismatch:{}:{}",
                        format_slug(f),
                        ext
                    )
                }
                _ => format!("decode_fail:{e}"),
            }
        };
        // EXIF 方向：image 不会自动应用，必须手动，否则 iPhone 竖拍导出后全部横躺（P0-21）。
        // 图形界面与命令行共用 decode_oriented —— P0-21 当年只修了界面那条路，
        // 命令行自己 decode()，同一张图界面是正的、脚本是躺的（2026-11-26 实测 4/4 全躺）。
        match decode_oriented(reader) {
            Ok(img) => img,
            Err(e) => {
                stats.fail_count += 1;
                rocktier_core::diagnostics::record_error("PW_CONVERT_FAILED", "image conversion failed");
                emit_progress(app_handle, src_path, "failed", &decode_error(e.to_string()), 0, 0);
                let _ = app_handle.emit("convert-stats", stats.clone());
                return;
            }
        }
    };

    // 解码是最大的单文件耗时点；取消赶在这里就不要再编码、更不要写盘。
    if cancel_flag.load(Ordering::Relaxed) { return; }
    img = apply_resize(img, request);

    // ── Encode ──
    let encoded_mem: Vec<u8> = match encode_output(&img, quality, request.lossless, out_ext) {
        Ok(b) => b,
        Err(e) => {
            stats.fail_count += 1;
            rocktier_core::diagnostics::record_error("PW_CONVERT_FAILED", "image conversion failed");
            emit_progress(app_handle, src_path, "failed", &e, 0, 0);
            let _ = app_handle.emit("convert-stats", stats.clone());
            return;
        }
    };

    // ── Write result ──
    if cancel_flag.load(Ordering::Relaxed) { return; }
    let new_size = encoded_mem.len() as i64;
    // 产出比原图大都没有写盘的意义：跳过并计入 skipped，不再谎报成功。
    // 这条只对 webp 成立 —— 产品叫 Pic2WebP，用户要的就是变小；选 AVIF 时用户要的是
    // **换格式**，webp→avif 变大是正常的，按旧规则跳过等于点了转换却什么都没发生。
    //
    // HEIC 同理、而且更极端：iPhone 的 HEIC 压缩率本来就比 WebP 高，同画质转出来
    // 几乎必然变大（2 MB 的 HEIC 转 WebP 常见 3–4 MB）。用户把 HEIC 拖进来要的是
    // 「浏览器打得开」「Windows 上看得见」，不是省那 1 MB。按旧规则这批会整批
    // 落在「已跳过」，一个产物都不出 —— 看起来像功能坏了。
    if out_ext == "webp" && !src_is_heic && new_size >= original_size && original_size > 0 {
        stats.skip_count += 1;
        stats.total_original += original_size;
        stats.total_converted += original_size;
        emit_progress(app_handle, src_path, "skipped", "skipped_bigger", 0, 0);
    } else if let Err(e) = write_atomically(&output_str, &encoded_mem) {
        stats.fail_count += 1;
        rocktier_core::diagnostics::record_error("PW_CONVERT_FAILED", "image conversion failed");
        emit_progress(app_handle, src_path, "failed", &format!("write_fail:{}", e), 0, 0);
    } else {
        // P0 修复：输出与源是同一个文件（如“覆盖”模式 + webp 输入）时，
        // 绝不能执行 delete_source —— 否则刚写好的输出会被当作“源文件”删掉，
        // 原图与结果双双丢失。此处只跳过删除，不做其他行为改变。
        let same_as_source = is_same_file(src_path, Path::new(&output_str));
        stats.total_original += original_size;
        stats.total_converted += new_size;
        // delta 必须**有符号**：HEIC/AVIF 这类「本来就会变大」的路径走不到上面的
        // skipped_bigger 分支，会真的写盘成功。旧代码 max(0) 把负增量抹成 0，
        // 前端于是退回 message 分支显示 `Saved 11055 KB` —— 2.4 MB 变 11 MB 却
        // 报「省了 11 MB」，方向完全反了（D-214 ③）。负数一路传到前端，
        // 由 sizeLineText 渲染成 `原图 → 产物`、pctBadge 渲染成 `+N%`。
        let saved_bytes = original_size - new_size;
        let saved_pct = if original_size > 0 { (saved_bytes * 100 / original_size) as i32 } else { 0 };
        stats.success_count += 1;
        let done_msg = if saved_bytes >= 0 {
            format!("saved:{}kb", new_size / 1024)
        } else {
            format!("grew:{}kb", new_size / 1024)
        };
        emit_progress_with_output(
            app_handle,
            src_path,
            "done",
            &done_msg,
            saved_bytes,
            saved_pct,
            Some(output_str.clone()),
        );
        write_responsive_variants(&img, &output_str, request, quality);

        if request.delete_source && !same_as_source
            && let Err(e) = std::fs::remove_file(src_path)
        {
            emit_progress(app_handle, src_path, "done", &format!("delete_fail:{}", e), saved_bytes, saved_pct);
        }
    }
    let _ = app_handle.emit("convert-stats", stats.clone());
}

/// Writes bytes to `path` atomically: temp file in the same directory, fsync, rename.
///
/// A plain `fs::write` truncates the target in place. A crash or a full disk then
/// leaves a truncated `.webp` — and a truncated webp is *itself valid input*, so the
/// next batch would happily re-encode the corpse and damage it further. The temp
/// name carries a per-process sequence number so concurrent writers cannot collide.
fn write_atomically(path: &str, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write as _;
    let target = Path::new(path);
    let dir = target.parent().ok_or_else(|| "invalid path".to_string())?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "invalid file name".to_string())?;
    let tmp = dir.join(format!(
        ".{}.{}.{}.tmp",
        name,
        std::process::id(),
        TMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    {
        let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        f.write_all(bytes).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
    }
    if let Err(e) = std::fs::rename(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    // Persist the rename itself, so the directory entry survives a crash too.
    // rename() 只发布了新名字，目录项本身可能还在页缓存里。
    #[cfg(unix)]
    {
        if let Ok(d) = std::fs::File::open(dir) {
            let _ = d.sync_all();
        }
    }
    Ok(())
}

/// Makes each concurrent write use its own temp file. See `write_atomically`.
static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

// ─── Main conversion command ────────────────────────────────────────

#[tauri::command]
fn start_convert(app: AppHandle, state: State<AppState>, request: ConvertRequest) -> Result<(), String> {
    // 转换是本应用唯一产出新文件的写操作：受授权闸门保护（FAMILY-LICENSE.md §2）。
    // 放在锁 is_converting 之前：过期用户不该进入"转换中"状态。
    ensure_write_allowed()?;
    let mut converting = state.is_converting.lock().map_err(|e| e.to_string())?;
    if *converting { return Err("ERR_ALREADY_CONVERTING".into()); }
    *converting = true;

    let ffmpeg = state.tool_paths.get("ffmpeg").and_then(|o| o.clone());
    let quality = request.quality.clamp(10, 100);

    let all_files = collect_convert_files(&request);
    if all_files.is_empty() { bail_and_unlock!(converting, "ERR_NO_FILES"); }

    let mut stats = ConvertResult {
        success_count: 0, skip_count: 0, fail_count: 0,
        total_original: 0, total_converted: 0, saved: 0, saved_pct: 0,
    };

    let app_handle = app.clone();
    let cancel_flag = state.cancel_flag.clone();
    cancel_flag.store(false, Ordering::Relaxed);
    drop(converting);

    std::thread::spawn(move || {
        // 转换总任务数（目录/递归展开后的真实数量）——前端进度条以此为分母
        let _ = app_handle.emit("convert-total", all_files.len());

        // 一次 panic（例如某张图让 libwebp 编码器炸掉）以前会把 is_converting 永久留在
        // true：转换按钮失效、关窗被拦，只能杀进程。catch_unwind 把 panic 降级为一次失败
        // 上报，下面的收尾必定执行；panic hook 会在控制台留下原因。
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            // 同批输出路径去重：a.jpg / a.png 这类同名不同扩展会解析出同一输出
            // 路径，后写者静默盖掉先写者而双双报成功——先到先得，后续加序号。
            let mut used_outputs: std::collections::HashSet<String> = std::collections::HashSet::new();
            for src_path in all_files.iter() {
                if cancel_flag.load(Ordering::Relaxed) { break; }
                convert_single_file(src_path, &request, &mut stats, &mut used_outputs, &app_handle,
                    &cancel_flag, &ffmpeg, quality);
            }

            // 产物可能比原图大；总量与单文件口径保持一致（不让步到负数）
            stats.saved = (stats.total_original - stats.total_converted).max(0);
            stats.saved_pct = if stats.total_original > 0 { (stats.saved * 100 / stats.total_original) as i32 } else { 0 };
        }));
        if outcome.is_err() {
            stats.fail_count += 1;
            rocktier_core::diagnostics::record_error("PW_INTERNAL_PANIC", "conversion worker panicked");
            emit_progress(&app_handle, "", "failed", "ERR_INTERNAL_PANIC", 0, 0);
        }
        let _ = app_handle.emit("convert-done", &stats);
        // 无论成功、失败还是 panic，都必须解锁——这是上面那条 panic 修复的意义所在。
        if let Some(state) = app_handle.try_state::<AppState>()
            && let Ok(mut converting) = state.is_converting.lock()
        {
            *converting = false;
        }
    });

    Ok(())
}

// ─── Output path helpers ────────────────────────────────────────────

/// 判断两个路径是否指向同一个文件。优先 canonicalize（可解析大小写、符号链接、
/// `..` 段）；任一侧解析失败时退回规范化字符串比较（Windows 大小写不敏感）。
fn is_same_file(a: &str, b: &Path) -> bool {
    let bp = Path::new(a);
    if let (Ok(ca), Ok(cb)) = (std::fs::canonicalize(bp), std::fs::canonicalize(b)) {
        return ca == cb;
    }
    let norm = |s: &str| {
        let s = s.replace('/', "\\");
        if cfg!(target_os = "windows") { s.to_lowercase() } else { s }
    };
    norm(a) == norm(&b.to_string_lossy())
}

/// 决定这一张的最终输出路径：命名规则 → 撞源改名 → 同批去重。
///
/// 为什么要单独成一段：`basename`（GUI 写死的模式）+ 同目录 + `.webp` 输入时，
/// 命名规则算出来的就是源文件本身。旧代码把这种情况直接送进「输出即源文件」的
/// 跳过分支，于是**所有** .webp 输入在默认设置下一个产物都不出 —— 2026-12-02
/// 用户报的「导入 webp 之后不管有没有压缩必要都不压缩」就是这一条。
///
/// 现在的分工：撞名就退让成 `photo-webp.webp` 继续转，原件不动；`overwrite`
/// 相反，那是用户明确要覆盖，仍交给调用方跳过（拿原件做不可逆重编码的风险不改）。
/// 判据见 tests 里 `webp_input_does_not_overwrite_itself`。
fn resolve_output_path(
    src_path: &str,
    stem: &str,
    request: &ConvertRequest,
    parent: &Path,
    quality: i32,
    used_outputs: &mut std::collections::HashSet<String>,
) -> PathBuf {
    let out_ext = output_ext(request);
    let filename = build_output_name(stem, out_ext, &request.naming_mode, quality);
    let mut path = build_output_path(&filename, request, parent, src_path);

    if request.naming_mode != "overwrite" && is_same_file(src_path, &path) {
        let alt = build_output_name(stem, out_ext, "webp-suffix", quality);
        path = build_output_path(&alt, request, parent, src_path);
    }

    // 去重放在改名之后：先 dedup 会把撞名的那个名字占进 used 集合，
    // 同批里另一张 `photo.jpg` 明明能正常出 `photo.webp`，却会被挤成 `photo-2.webp`。
    dedup_output_path(path, used_outputs)
}

fn build_output_name(stem: &str, ext: &str, naming_mode: &str, quality: i32) -> String {
    match naming_mode {
        "overwrite" => format!("{}.{}", stem, ext),
        // 后缀取输出格式名而不是写死 webp：photo.tif → photo-webp.webp / photo-avif.avif
        "webp-suffix" => format!("{}-{}.{}", stem, ext, ext),
        "q-suffix" => format!("{}-q{}.{}", stem, quality, ext),
        "ts-suffix" => {
            use std::time::{SystemTime, UNIX_EPOCH};
            let ts = SystemTime::now()
                .duration_since(UNIX_EPOCH).unwrap_or_default()
                .as_millis();
            format!("{}-{}.{}", stem, ts, ext)
        }
        _ => format!("{}.{}", stem, ext),
    }
}

/// 同批输出去重：同批内撞名时追加 -2/-3 序号（跨批覆盖属命名模式的既有语义，不动）。
fn dedup_output_path(path: PathBuf, used: &mut std::collections::HashSet<String>) -> PathBuf {
    if used.insert(path.to_string_lossy().to_string()) {
        return path;
    }
    let dir = path.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("output").to_string();
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("webp").to_string();
    for n in 2..1000 {
        let cand = dir.join(format!("{}-{}.{}", stem, n, ext));
        if used.insert(cand.to_string_lossy().to_string()) {
            return cand;
        }
    }
    path
}

fn build_output_path(filename: &str, request: &ConvertRequest, parent: &Path, src_path: &str) -> PathBuf {
    match &request.output_dir {
        Some(dir) => {
            let dir_path = Path::new(dir);
            std::fs::create_dir_all(dir_path).ok();
            
            if request.preserve_structure {
                // Compute relative path from base_dir to src file's parent
                let base = request.base_dir.as_deref().unwrap_or("");
                let base_path = Path::new(base);
                let src_parent = Path::new(src_path).parent().unwrap_or(Path::new(""));
                if let Ok(rel) = src_parent.strip_prefix(base_path) {
                    let full_dir = dir_path.join(rel);
                    std::fs::create_dir_all(&full_dir).ok();
                    return full_dir.join(filename);
                }
            }
            dir_path.join(filename)
        }
        None => parent.join(filename),
    }
}

// ─── Command timeout helper ─────────────────────────────────────────

fn run_cmd_timeout(cmd: &mut Command, secs: u64, cancel_flag: &Arc<AtomicBool>) -> (i32, String) {
    let mut child = match cmd
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => return (-1, format!("spawn_fail:{}", e)),
    };

    let _pid = child.id();
    let (exit_tx, exit_rx) = mpsc::channel();
    let (out_tx, out_rx) = mpsc::channel();
    let (err_tx, err_rx) = mpsc::channel();
    let (kill_tx, kill_rx) = mpsc::channel();
    let cancelled = Arc::new(AtomicBool::new(false));

    if let Some(stdout) = child.stdout.take() {
        let cancelled_r = cancelled.clone();
        std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = std::io::BufReader::new(stdout).read_to_string(&mut buf);
            if !cancelled_r.load(Ordering::Relaxed) {
                let _ = out_tx.send(buf);
            }
        });
    }
    if let Some(stderr) = child.stderr.take() {
        let cancelled_r = cancelled.clone();
        std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = std::io::BufReader::new(stderr).read_to_string(&mut buf);
            if !cancelled_r.load(Ordering::Relaxed) {
                let _ = err_tx.send(buf);
            }
        });
    }

    let cancel_flag_w = cancel_flag.clone();
    let exit_tx2 = exit_tx.clone();
    std::thread::spawn(move || {
        loop {
            match kill_rx.try_recv() {
                Ok(()) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                Err(mpsc::TryRecvError::Empty) => {}
                Err(mpsc::TryRecvError::Disconnected) => break,
            }
            if cancel_flag_w.load(Ordering::Relaxed) {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
            match child.try_wait() {
                Ok(Some(status)) => {
                    let _ = exit_tx2.send(Ok(status));
                    break;
                }
                Ok(None) => {
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(e) => {
                    let _ = exit_tx2.send(Err(e));
                    break;
                }
            }
        }
    });

    let start = std::time::Instant::now();
    let result = loop {
        match exit_rx.recv_timeout(Duration::from_millis(100)) {
            Ok(Ok(s)) => break Ok(s),
            Ok(Err(_)) => break Err(1i32),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if cancel_flag.load(Ordering::Relaxed) {
                    cancelled.store(true, Ordering::Relaxed);
                    let _ = kill_tx.send(());
                    break Err(2i32);
                }
                if start.elapsed() >= Duration::from_secs(secs) {
                    break Err(3i32);
                }
                continue;
            }
            Err(_) => break Err(4i32),
        }
    };
    match result {
        Ok(s) => {
            let code = s.code().unwrap_or(-1);
            let out = out_rx.recv_timeout(Duration::from_secs(3)).unwrap_or_default();
            let err = err_rx.recv_timeout(Duration::from_secs(3)).unwrap_or_default();
            let _ = kill_tx.send(());
            (code, format!("{}{}", out, err))
        }
        Err(2) => {
            std::thread::sleep(Duration::from_millis(100));
            (-1, "cancelled".into())
        }
        Err(1) => (-1, "ERR_PROCESS".into()),
        Err(4) => (-1, "ERR_CHANNEL".into()),
        Err(_) => {
            cancelled.store(true, Ordering::Relaxed);
            let _ = kill_tx.send(());
            std::thread::sleep(Duration::from_millis(200));
            (-1, format!("timeout:{}s", secs))
        }
    }
}

fn emit_progress(app: &AppHandle, file: &str, status: &str, message: &str, saved_bytes: i64, saved_pct: i32) {
    emit_progress_with_output(app, file, status, message, saved_bytes, saved_pct, None);
}

fn emit_progress_with_output(
    app: &AppHandle,
    file: &str,
    status: &str,
    message: &str,
    saved_bytes: i64,
    saved_pct: i32,
    output_path: Option<String>,
) {
    let progress = FileProgress {
        file: file.to_string(),
        status: status.to_string(),
        message: message.to_string(),
        saved_bytes,
        saved_pct,
        output_path,
    };
    let _ = app.emit("convert-progress", &progress);
}

// ─── CLI mode ───────────────────────────────────────────────────────

pub fn run_cli(args: &[String]) {
    eprintln!("Pic2WebP CLI mode — v1.7.0");
    eprintln!("Usage: pic2webp --cli <files...> [--quality 80] [--lossless] [--format webp|avif] [--resize 1920] [--output-dir dir]");
    eprintln!();
    
    let mut files: Vec<String> = Vec::new();
    let mut quality = 80i32;
    let mut lossless = false;
    let mut format = "webp".to_string();
    let mut resize_w: Option<u32> = None;
    let mut output_dir: Option<String> = None;
    let mut recursive = false;
    
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--quality" | "-q" => {
                i += 1;
                if i < args.len() { quality = args[i].parse().unwrap_or(80); }
            }
            "--lossless" | "-l" => lossless = true,
            "--format" | "-f" => {
                i += 1;
                if i < args.len() {
                    format = if args[i].eq_ignore_ascii_case("avif") { "avif".into() } else { "webp".into() };
                }
            }
            "--resize" | "-r" => {
                i += 1;
                if i < args.len() { resize_w = args[i].parse().ok(); }
            }
            "--output-dir" | "-o" => {
                i += 1;
                if i < args.len() { output_dir = Some(args[i].clone()); }
            }
            "--recursive" => recursive = true,
            "--help" | "-h" => {
                eprintln!("Options:");
                eprintln!("  -q, --quality N     Quality (10-100, default 80)");
                eprintln!("  -l, --lossless      Lossless encoding (webp only; AVIF has no lossless mode)");
                eprintln!("  -f, --format F      Output format: webp (default) or avif");
                eprintln!("  -r, --resize W      Resize to width W (preserves aspect ratio)");
                eprintln!("  -o, --output-dir D  Output directory");
                eprintln!("      --recursive     Process subdirectories");
                return;
            }
            _ => {
                if !args[i].starts_with('-') {
                    files.push(args[i].clone());
                }
            }
        }
        i += 1;
    }
    
    if files.is_empty() {
        eprintln!("Error: no input files specified");
        return;
    }
    
    // Collect all files
    /* --recursive 扫目录时同样只认那张表：`--recursive` 少一个后缀就是整批漏掉。 */
    let supported = SUPPORTED_EXTS;
    let mut all_files: Vec<String> = Vec::new();
    for f in &files {
        let path = Path::new(f);
        if path.is_dir() && recursive {
            for entry in walkdir::WalkDir::new(path)
                .into_iter().filter_map(|e| e.ok())
                .filter(|e| e.file_type().is_file())
            {
                let ext = entry.path().extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
                if supported.contains(&ext.as_str()) {
                    all_files.push(entry.path().to_string_lossy().to_string());
                }
            }
        } else if path.is_file() {
            all_files.push(f.clone());
        }
    }
    
    eprintln!("Processing {} files...", all_files.len());
    let mut success = 0u32;
    let mut fail = 0u32;
    let mut total_saved: i64 = 0;
    
    for src in &all_files {
        let path = Path::new(src);
        let _ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("output");
        let parent = path.parent().unwrap_or(Path::new(""));
        
        let ofmt = format.as_str();
        let out_name = format!("{}-{}.{}", stem, ofmt, ofmt);
        let out_path = match &output_dir {
            Some(d) => { std::fs::create_dir_all(d).ok(); Path::new(d).join(&out_name) }
            None => parent.join(&out_name),
        };
        
        let original_size = std::fs::metadata(src).map(|m| m.len() as i64).unwrap_or(0);
        
        // Decode —— 走 decode_oriented，与图形界面同一条路（EXIF 方向要转正）。
        // HEIC 是唯一例外：image crate 里没有这条解码器，走 decode_heic（macOS
        // 的 ImageIO）。两条路必须在这里就分岔，不能指望 with_guessed_format
        // 认得出 ftyp 容器 —— 它认不出。
        let decoded = if is_heic_source(path) {
            decode_heic(path)
        } else {
            ImageReader::open(src)
                .map_err(|e| format!("open_fail:{}", e))
                .and_then(|r| r.with_guessed_format().map_err(|e| format!("format_fail:{}", e)))
                .and_then(|r| decode_oriented(r).map_err(|e| format!("decode_fail:{}", e)))
        };
        let img = match decoded {
            Ok(img) => img,
            Err(e) => { eprintln!("  FAIL: {} — {}", src, e); fail += 1; continue; }
        };
        
        // Resize
        let img = if let Some(w) = resize_w {
            img.resize(w, u32::MAX, image::imageops::FilterType::Lanczos3)
        } else { img };
        
        // Encode —— 与图形界面走同一个入口，避免两条路径各自演化。
        // 旧代码这里返回 webp 库的 `Memory`（靠 Deref 取字节），统一入口后直接是 Vec<u8>。
        let result: Result<Vec<u8>, String> = encode_output(&img, quality, lossless, ofmt);

        match result {
            Ok(mem) => {
                let new_size = mem.len() as i64;
                if let Err(e) = std::fs::write(&out_path, &*mem) {
                    eprintln!("  FAIL: {} — write error: {}", src, e);
                    fail += 1;
                } else {
                    let saved = original_size - new_size;
                    total_saved += saved;
                    success += 1;
                    eprintln!("  OK: {} → {} ({}KB → {}KB, saved {}KB)",
                        src, out_path.display(),
                        original_size / 1024, new_size / 1024, saved / 1024);
                }
            }
            Err(e) => { eprintln!("  FAIL: {} — encode error: {:?}", src, e); fail += 1; }
        }
    }
    
    eprintln!("\nDone: {} success, {} failed, total saved: {}KB", success, fail, total_saved / 1024);
}

pub mod menu;

/* ── 文件关联（双击 / 「打开方式」）：冷启动两段（tao#1235）──
   与 MD/Write/Sign/PDF/OCR 同款：Windows/Linux 冷启动路径在 argv（main.rs
   只把 `--cli` 分走，其余参数原样带到这里），macOS 经 RunEvent::Opened；
   两者都先镜像到 InitialFile，前端挂载后查 initial_file、热启动听
   open-file。Opened 可能早于 setup（托管状态还不存在），所以先入
   PENDING_DOCS 进程级队列、setup 搬运；「查询之后、监听之前」的空窗由
   on_page_load 补发堵住。 */

/// 冷启动时经文件关联送入的图片路径。
pub struct InitialFile(Mutex<Option<String>>);

/// 启动期到达的文档队列（tao#1235：冷启动时 `application:openURLs:` 早于
/// setup/托管状态，`try_state` 拿不到任何东西，必须在进程级静态里排队，
/// setup 完成后再搬进 `InitialFile`。Chromium 的 `_startupComplete` 同款）。
static PENDING_DOCS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// 与前端 `src/formats.js` 的 FORMAT_ALIASES 一致 —— **一个后缀都不许少**。
///
/// 这张表是后端唯一的格式门：`is_supported_path` 管双击/「打开方式」进来的文件，
/// `collect_convert_files` 管界面上点转换的那一批，`run_cli` 的目录扫描也用它。
/// 少一个后缀的后果不是报错，是**静默丢弃**：`.tif` 曾漏在这里，于是
/// ① 文件面板里能选、列表里也有，点转换却一个产物都不出；
/// ② 双击 `.tif`（MSIX 与 Info.plist 都声明了这个后缀）只开出一个空窗口。
/// 判据见 `tests/formats.test.mjs` 的「后端白名单要覆盖前端别名表」。
///
/// HEIC/HEIF 只在 macOS 上出现：解码靠系统 ImageIO，Windows 与 Linux 没有
/// 对应能力（WIC 那条要额外背 HEVC 扩展，且装不装由用户决定，不可靠）。
/// 与其让它们在面板里可选中再失败，不如从门表里就去掉 —— 前端
/// `formats.js` 用同一套平台判断，两边始终一致。
#[cfg(target_os = "macos")]
const SUPPORTED_EXTS: [&str; 10] = [
    "jpg", "jpeg", "png", "webp", "gif", "bmp", "tif", "tiff", "heic", "heif",
];
#[cfg(not(target_os = "macos"))]
const SUPPORTED_EXTS: [&str; 8] = ["jpg", "jpeg", "png", "webp", "gif", "bmp", "tif", "tiff"];

fn is_supported_path(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) => SUPPORTED_EXTS.contains(&ext.to_ascii_lowercase().as_str()),
        None => false,
    }
}

/// 从命令行参数取第一个受支持的图片（Windows/Linux 双击关联文件即在此）。
fn file_from_args() -> Option<String> {
    std::env::args()
        .skip(1)
        .find(|a| is_supported_path(Path::new(a)))
}

/// 前端挂载后拉取冷启动文档。
#[tauri::command]
fn initial_file(state: State<InitialFile>) -> Option<String> {
    state.0.lock().ok().and_then(|s| s.clone())
}

// ─── App builder ────────────────────────────────────────────────────

/// 粘贴的剪贴板图片先写到缓存目录，再进正常转换队列；不越过授权闸门（转换仍走 start_convert）。
#[tauri::command]
fn stage_clipboard_image(app: AppHandle, bytes: Vec<u8>, ext: String) -> Result<String, String> {
    const MAX_CLIPBOARD_BYTES: usize = 50 * 1024 * 1024;
    if bytes.is_empty() {
        return Err("Clipboard image is empty.".to_string());
    }
    if bytes.len() > MAX_CLIPBOARD_BYTES {
        return Err("Clipboard image exceeds 50 MB limit.".to_string());
    }
    let safe_ext = match ext.trim().to_ascii_lowercase().as_str() {
        "png" => "png",
        "jpg" | "jpeg" => "jpg",
        _ => return Err("Unsupported clipboard image format (expected PNG or JPG).".to_string()),
    };
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!("clipboard-pic2webp-{stamp}.{safe_ext}"));
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
fn record_client_error(code: String, detail: String) {
    rocktier_core::diagnostics::record_client_error(&code, &detail);
}

#[tauri::command]
fn request_app_review() -> bool {
    crate::license::channel() == "mas" && rocktier_storekit::request_review()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 单实例（2026-12-02）：第二个实例与第一个共用同一个 EBWebView 用户数据目录，
    // WebView2 会初始化失败 —— Windows 安装版实测：第二次启动的窗口停在 160x28、
    // JS 完全不执行、点关闭（WM_CLOSE / SC_CLOSE / CloseWindow / Alt+F4）毫无反应，
    // 只能 taskkill。改成把 argv 转交给已运行实例，并把它唤到前台。
    #[cfg(desktop)]
    let builder = tauri::Builder::default().plugin(tauri_plugin_single_instance::init(
        |app, argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
            if let Some(path) = argv
                .iter()
                .skip(1)
                .find(|a| is_supported_path(Path::new(a)))
            {
                if let Some(state) = app.try_state::<InitialFile>()
                    && let Ok(mut slot) = state.0.lock()
                {
                    *slot = Some(path.clone());
                }
                // 热启动走 open-file：前端 src/app.js 已在 listen 这个事件。
                let _ = app.emit("open-file", path);
            }
        },
    ));
    #[cfg(not(desktop))]
    let builder = tauri::Builder::default();

    let app = builder
        .on_menu_event(|app, event| {
            // 菜单「退出」走窗口关闭，而不是 app.exit：后者绕过 CloseRequested 守卫，
            // 转换进行中会连问都不问就退。取不到窗口时用 app.exit 兜底，保证不是死键。
            if event.id().0.as_str() == "quit" {
                match app.get_webview_window("main") {
                    Some(window) => {
                        let _ = window.close();
                    }
                    None => app.exit(0),
                }
                return;
            }
            if event.id().0.as_str() == "export-diagnostics" {
                rocktier_core::export_diagnostics!(app, "Rocktier Pic2WebP");
                return;
            }
            // Windows 真全屏（替代 muda 在 Win 上无效的 PredefinedMenuItem::fullscreen）
            if event.id().0.as_str() == "win-fullscreen" {
                if let Some(win) = app.webview_windows().values().next().cloned() {
                    let _ = win.set_fullscreen(!win.is_fullscreen().unwrap_or(false));
                }
                return;
            }
            // Windows Minimize 用自定义项：预置项在 Windows 会渲染出无效的 Ctrl+M
            if event.id().0.as_str() == "win-minimize" {
                if let Some(win) = app.webview_windows().values().next().cloned() {
                    let _ = win.minimize();
                }
                return;
            }
            let _ = app.emit("menu-action", event.id().0.clone());
        })
        .plugin(tauri_plugin_dialog::init())
        // 2026-11-25：窗口尺寸/位置记忆（8 款此前全缺，HIG 清单一条）。
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let tool_paths = resolve_tools(app.handle());
            app.manage(AppState {
                is_converting: Mutex::new(false),
                tool_paths,
                cancel_flag: Arc::new(AtomicBool::new(false)),
                should_close: Arc::new(AtomicBool::new(false)),
            });
            // 授权状态的落盘目录。取不到就留空，current_license() 会按"不拦截"处理
            // —— 宁可少拦一次，也不能因为一个目录取不到把用户锁在外面（与 MD/PDF 同款）。
            if let Ok(dir) = app.path().app_data_dir() {
                rocktier_core::diagnostics::install_panic_hook(dir.clone());
                let _ = LICENSE_DIR.set(dir);
            }
            crate::license::warm_mas_cache();
            let _ = APP_HANDLE.set(app.handle().clone());
            // 兜底（2026-12-02 Windows 实测）：窗口尺寸恢复 / WebView2 初始化异常时
            // 会得到 160x28 这种远小于 minWidth(640)/minHeight(440) 的窗口 —— 渲染区
            // 接近 0，JS 不执行，用户看到一个既没内容也关不掉的空壳。这里钳回配置尺寸，
            // 让窗口至少是可用的；真正的原因（WebView2 起不来）由单实例插件挡在前面。
            if let Some(win) = app.get_webview_window("main")
                && let Ok(size) = win.inner_size()
            {
                let sf = win.scale_factor().unwrap_or(1.0);
                let (w, h) = (f64::from(size.width) / sf, f64::from(size.height) / sf);
                if w < 640.0 || h < 440.0 {
                    let _ = win.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
                        860.0_f64.max(w),
                        620.0_f64.max(h),
                    )));
                }
            }
            // 双击关联图片冷启动（Windows/Linux）：argv 里的路径先缓冲起来。
            app.manage(InitialFile(Mutex::new(file_from_args())));
            // tao#1235：把冷启动队列里的文档搬进托管状态（setup 晚于
            // application:openURLs:，此刻托管状态与窗口才真正可用）。
            let queued: Vec<String> = PENDING_DOCS
                .lock()
                .expect("PENDING_DOCS poisoned")
                .drain(..)
                .collect();
            if let Some(first) = queued.first()
                && let Some(state) = app.try_state::<InitialFile>()
                && let Ok(mut slot) = state.0.lock()
            {
                *slot = Some(first.clone());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event
                && let Some(state) = window.try_state::<AppState>()
                && let Ok(converting) = state.is_converting.lock()
                && *converting
                && !state.should_close.load(Ordering::Relaxed)
            {
                api.prevent_close();
                let _ = window.emit("confirm-close", ());
            }
        })
        .invoke_handler(tauri::generate_handler![
            record_client_error,
            request_app_review,
            stage_clipboard_image,
            initial_file,
            sample_image,
            start_convert, cancel_convert, force_close, get_file_size,
            check_disk_space, is_dir, generate_thumbnail, build_menu,
            export_failed_list,
            open_url,
            open_dir,
            report_machine_fingerprint,
            license_status, store_receipt, clear_receipt, mas_purchase, mas_restore,
            store_default_output_dir,
            share::share_items,
        ])
        // 冷启动竞态补发：Opened 事件可能落在「前端查询 initial_file 之后、
        // 监听器挂载之前」的空窗里。页面加载完成时若仍有待开文档，再补发一次 ——
        // 前端 addFiles 自带同路径去重，重复送达无副作用。
        .on_page_load(|window, payload| {
            if !matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                return;
            }
            if let Some(state) = window.app_handle().try_state::<InitialFile>()
                && let Ok(slot) = state.0.lock()
                && let Some(path) = slot.as_ref()
            {
                let _ = window.emit("open-file", path.clone());
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_app_handle, _event| {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = _event {
            for url in urls {
                let Ok(path) = url.to_file_path() else { continue };
                let Some(path) = path.to_str() else { continue };
                if !is_supported_path(Path::new(path)) {
                    continue;
                }
                // tao#1235：冷启动时该事件在 setup/托管状态存在之前直达，所以先入
                // 进程级队列，setup 再搬运。热启动先排空队列：队列只在 setup 里
                // drain 一次，不排则每打开一个文件就多残留一条（缓慢内存泄漏）。
                if let Ok(mut q) = PENDING_DOCS.lock() {
                    q.clear();
                    q.push(path.to_string());
                }
                if let Some(state) = _app_handle.try_state::<InitialFile>()
                    && let Ok(mut slot) = state.0.lock()
                {
                    *slot = Some(path.to_string());
                }
                let _ = _app_handle.emit("open-file", path);
                break;
            }
        }
    });
}

/// 前端挂载后（及语言切换时）按 UI 语言重建菜单。
#[tauri::command]
fn build_menu(app: tauri::AppHandle, lang: String) -> Result<(), String> {
    menu::build(&app, &lang).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2026-12-02 用户报「导入 webp 之后不管有没有压缩必要都不压缩」的回归钉子。
    ///
    /// GUI 的命名模式写死 `basename`，`.webp` 输入算出来的输出就是它自己，
    /// 旧代码在写盘前直接跳过 —— 整类输入零产出。这里钉住「必须退让改名」。
    #[test]
    fn webp_input_does_not_overwrite_itself() {
        let mut used = std::collections::HashSet::new();
        let req = ConvertRequest {
            naming_mode: "basename".into(),
            quality: 80,
            ..Default::default()
        };
        let parent = Path::new("/tmp/rt-resolve-test");
        let src = "/tmp/rt-resolve-test/photo.webp";
        let out = resolve_output_path(src, "photo", &req, parent, 80, &mut used);
        assert_eq!(
            out.file_name().and_then(|n| n.to_str()),
            Some("photo-webp.webp"),
            "basename + .webp 输入必须退让改名，否则会被当成「输出即源文件」跳过"
        );
        assert!(!is_same_file(src, &out), "改名后的输出不能仍是源文件");
    }

    /// 非同行扩展名输入不受影响：`photo.jpg` 照旧产出 `photo.webp`。
    #[test]
    fn other_extensions_keep_their_basename() {
        let mut used = std::collections::HashSet::new();
        let req = ConvertRequest {
            naming_mode: "basename".into(),
            quality: 80,
            ..Default::default()
        };
        let parent = Path::new("/tmp/rt-resolve-test");
        let out = resolve_output_path("/tmp/rt-resolve-test/photo.jpg", "photo", &req, parent, 80, &mut used);
        assert_eq!(out.file_name().and_then(|n| n.to_str()), Some("photo.webp"));
    }

    /// `overwrite` 是用户明确要求覆盖，仍指向源文件（由调用方跳过写盘）。
    #[test]
    fn overwrite_mode_still_targets_the_source() {
        let mut used = std::collections::HashSet::new();
        let req = ConvertRequest {
            naming_mode: "overwrite".into(),
            quality: 80,
            ..Default::default()
        };
        let parent = Path::new("/tmp/rt-resolve-test");
        let src = "/tmp/rt-resolve-test/photo.webp";
        let out = resolve_output_path(src, "photo", &req, parent, 80, &mut used);
        assert!(
            is_same_file(src, &out),
            "overwrite 模式仍指向源文件，不可逆重编码的风险交给调用方回避"
        );
    }

    #[test]
    fn disk_probe_walks_up_from_missing_path() {
        // 输出目录可能还不存在：探测应上溯到第一个存在的祖先（此处即临时目录）
        let missing = std::env::temp_dir().join("pic2webp-probe-nope/deeper/still-nope");
        let free = check_disk_space(missing.to_string_lossy().to_string());
        assert!(free.is_ok(), "probe failed: {:?}", free.err());
        assert!(free.unwrap() > 0);
    }

    #[test]
    fn disk_probe_existing_dir() {
        let free = check_disk_space(std::env::temp_dir().to_string_lossy().to_string());
        assert!(free.is_ok(), "probe failed: {:?}", free.err());
        assert!(free.unwrap() > 0);
    }

    #[test]
    fn disk_probe_file_probes_its_parent() {
        // 传一个文件路径也应可用（取其所在卷）
        let f = std::env::temp_dir().join("pic2webp-probe-file.bin");
        std::fs::write(&f, b"x").unwrap();
        let free = check_disk_space(f.to_string_lossy().to_string());
        assert!(free.is_ok(), "probe failed: {:?}", free.err());
        assert!(free.unwrap() > 0);
        std::fs::remove_file(&f).ok();
    }

    #[test]
    fn fill_with_one_dimension_scales_instead_of_returning_original() {
        // 只给宽、模式 fill：旧行为原样返回，用户设了尺寸却看不出变化。
        let img = image::DynamicImage::new_rgb8(400, 200);
        let req = ConvertRequest {
            resize_enabled: true,
            resize_width: Some(100),
            resize_height: None,
            resize_mode: "fill".into(),
            ..Default::default()
        };
        let out = apply_resize(img, &req);
        assert_eq!(out.width(), 100);
        assert_eq!(out.height(), 50, "等比缩放到给定边，不应改变纵横比");

        // 两边都给时仍是精确拉伸（fill 的语义不变）。
        let img = image::DynamicImage::new_rgb8(400, 200);
        let req = ConvertRequest {
            resize_enabled: true,
            resize_width: Some(100),
            resize_height: Some(100),
            resize_mode: "fill".into(),
            ..Default::default()
        };
        let out = apply_resize(img, &req);
        assert_eq!((out.width(), out.height()), (100, 100));
    }

    /// 验收（AVIF 输出）：`output_format` 只在明确写 "avif" 时才换扩展名。
    /// 这条是**向后兼容的钉子** —— 老前端不带这个字段、`Default` 给的是空串，
    /// 任何「意外落到 avif」的实现都会让老脚本产出没人认识的扩展名。
    #[test]
    fn avif_is_opt_in_and_everything_else_falls_back_to_webp() {
        let mut req = ConvertRequest::default();
        assert_eq!(output_ext(&req), "webp", "Default（空串）必须是 webp");
        req.output_format = "AVIF".into();
        assert_eq!(output_ext(&req), "avif", "大小写不敏感");
        req.output_format = "jpeg".into();
        assert_eq!(output_ext(&req), "webp", "未知值不许悄悄变成别的格式");
    }

    /// 验收（AVIF 输出）：真编一次，产出必须是能认出来的 AVIF（`ftyp` box + `avif` 品牌），
    /// 不是空字节、也不是「扩展名改了内容还是 WebP」。
    #[test]
    fn avif_encoding_produces_a_real_avif_file() {
        // 32×32 纯色：够小够快，ravif 在 CI 上也是毫秒级。
        let img = image::DynamicImage::new_rgb8(32, 32);
        let out = encode_output(&img, 80, false, "avif").expect("avif encode failed");
        assert!(out.len() > 64, "AVIF 产物过短，多半是编码没跑起来");
        assert_eq!(&out[4..8], b"ftyp", "ISO-BMFF 必须在偏移 4 处是 ftyp box");
        assert_eq!(&out[8..12], b"avif", "major brand 必须是 avif");
    }

    /// 验收（AVIF 输出）：质量越界不能让进程崩 —— ravif 的 `with_quality` 在
    /// 1..=100 之外直接 panic。界面上质量是下拉固定值，但命令行 `--quality 0`
    /// 是用户能敲的。
    #[test]
    fn avif_quality_is_clamped_instead_of_panicking() {
        let img = image::DynamicImage::new_rgb8(16, 16);
        assert!(encode_output(&img, 0, false, "avif").is_ok(), "quality 0 应被夹到 1");
        assert!(encode_output(&img, 400, false, "avif").is_ok(), "quality 400 应被夹到 100");
    }

    /// 验收（FAMILY-LICENSE.md §6）：把试用起始时间改到过期后，
    /// 写命令的闸门 `ensure_write_allowed` 必须返回含 `LICENSE_EXPIRED` 的错误。
    /// 构造法照 license.rs 既有测试：直接往状态目录里写起始时间戳。
    #[test]
    fn an_expired_trial_makes_the_write_gate_return_license_expired() {
        // 闸门真实生效的前提：ENFORCE + 直链渠道 + 公钥已配（测试构建三条都成立，
        // 与 license.rs 的 a_configured_key_in_the_direct_channel_engages_the_gate 同源）。
        assert!(
            license::enforced(),
            "测试前提：ENFORCE=true、直链渠道、公钥已配时 enforced() 应为 true"
        );

        let dir = std::env::temp_dir().join(format!("rt-wp-license-gate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // LICENSE_DIR 是进程级单例：本测试是唯一设置它的测试。若将来有人加第二条，
        // 后到的 set 会失败 —— 那时合并两条测试，不要让闸门测试静默跑偏。
        if LICENSE_DIR.set(dir.clone()).is_err() {
            panic!("LICENSE_DIR 已被其他测试设置，闸门测试无法控制状态目录");
        }

        // 试用期第一天：写操作放行。
        let now = now_secs();
        // 文件名即 license.rs 的 STATE_FILE（模块私有常量，这里按值写）。
        std::fs::write(dir.join("state.bin"), now.to_string()).unwrap();
        assert_eq!(ensure_write_allowed(), Ok(()), "试用期内写操作必须放行");

        // 把试用起始时间改到 30 天前：状态 = Expired，必须被拦，错误码固定。
        std::fs::write(dir.join("state.bin"), (now - 30 * 86_400).to_string()).unwrap();
        let err = ensure_write_allowed().unwrap_err();
        assert!(
            err.contains("LICENSE_EXPIRED"),
            "过期后写操作应返回 LICENSE_EXPIRED，实际为 {err}"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// 空态「Try a sample」：把内置示例图写到缓存目录并返回路径。
#[tauri::command]
fn sample_image(app: tauri::AppHandle) -> Result<String, String> {
    use tauri::Manager as _;
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("sample-image.png");
    std::fs::write(&path, include_bytes!("../../src/sample-image.png"))
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}
