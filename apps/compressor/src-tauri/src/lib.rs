use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::io::Cursor;
use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri_plugin_opener::OpenerExt;
use tauri::{Emitter, Manager, WindowEvent};

/// Stage 330 task 3: thumbnail for Before/After comparison. Only image inputs
/// reach this command; PDF/Office results stay on the existing path.
#[tauri::command]
fn generate_thumbnail(path: String, size: Option<u32>) -> Result<String, String> {
    use base64::Engine;
    let sz = size.unwrap_or(1600).clamp(1, 4096);
    let img = image::ImageReader::open(&path)
        .map_err(|e| format!("open_fail:{}", e))?
        .with_guessed_format()
        .map_err(|e| format!("format_fail:{}", e))?
        .decode()
        .map_err(|e| format!("decode_fail:{}", e))?;
    let thumb = img.resize(sz, sz, image::imageops::FilterType::Lanczos3);
    let mut buf = Cursor::new(Vec::new());
    thumb
        .write_to(&mut buf, image::ImageFormat::WebP)
        .map_err(|e| format!("encode_fail:{}", e))?;
    let base64 = base64::engine::general_purpose::STANDARD.encode(buf.into_inner());
    Ok(format!("data:image/webp;base64,{}", base64))
}

// 授权：试用状态与回执验签（单一来源 docs/rocktier/license.rs，规程 FAMILY-LICENSE.md）。
// 写命令的拦截在下方 ensure_write_allowed，界面在前端 LicenseDialog。
// 注意：Compressor 的 ENFORCE=false（B.9-2，官网尚不可购）——闸门接好但只记账不拦截。
/// 家族内唯一的产品标识，用作试用记录的副存储命名空间。
///
/// 必须与 `tauri.conf.json` 的 `bundle.identifier` 逐字一致 ——
/// 副存储按它分文件，改了会导致老用户的试用记录读不到（等于白送 7 天）。
/// 改动时两处必须同步。
pub const APP_KEY: &str = "Rocktier.RocktierCompressor";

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
/// 用全局而不是给每个写命令各加一个参数：那会让所有命令签名都多一个与业务无关的
/// 参数，而它也不是业务状态，读它不需要与压缩任务同步。
static LICENSE_DIR: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

pub fn init_license_dir(dir: std::path::PathBuf) {
    let _ = LICENSE_DIR.set(dir);
}

/// 供闸门发事件用。setup 注入；即使没注入也照样能拦截，只是界面不会自动弹窗。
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
/// 就是一道缝；命令层是所有写操作的必经之路。Compressor 的写命令是 compress_file
/// （前端逐文件循环调用，天然逐个过闸）与 batch_compress（Rust 批量入口，虽暂无前端
/// 调用方，照 FAMILY-LICENSE.md §2「及批量入口」一并看住）；读操作一律不拦。
///
/// 错误码固定为 `LICENSE_EXPIRED`，前端凭它弹购买/激活框。
///
/// 当前 `ENFORCE=false`（B.9-2：官网尚不可购）——本函数恒返回 `Ok(())`，但接线和
/// 事件链保持就绪，官网上架可购后把 license.rs 的开关改 true 即生效。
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
    /// 仅 `licensed` 时有值（`CO` 单品 / `FL` 全家桶）。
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

/// §二-2 ②：空态的 Try Sample —— 把内置样张写到缓存目录并回传路径，
/// 用户不必先去找文件就能看到真实读数。与 Pic2WebP 的 `sample_image` 同形
/// （同一张样张，家族「试一试」的入口应当是同一个东西）。
/// 同样**不能加 `pub`**（E0255，理由见 `mas_purchase` 上方那条注释）。
#[tauri::command]
fn sample_image(app: tauri::AppHandle) -> Result<String, String> {
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("sample-image.png");
    std::fs::write(&path, include_bytes!("../../src/sample-image.png"))
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// 供界面展示：剩余试用天数 / 是否已激活 / 当前渠道。
///
/// ⚠️ 不能加 `pub`：Compressor 的命令都定义在 crate 根（lib.rs），而 `#[tauri::command]`
/// 对 `pub` 命令会生成 `#[macro_export]`，宏被提升到 crate 根后与本地定义同名冲突
/// （E0255，MD 模板验证发现的坑）。
/// MAS：发起内购（StoreKit 系统面板）。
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

/// MAS：恢复购买。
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

/// 保存服务端签出的回执并立即验签。
///
/// 联网换回执的那一步在**前端**做（`fetch` 到 rocktier.com/api/activate），
/// 为的是不引入 HTTP 客户端依赖；但**验签与落盘必须在这里** —— 前端拿到的只是一段
/// 待验的字符串，能证明它有效与否的只有公钥。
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

/// Platform-specific compress-engine binary name.
#[cfg(target_os = "macos")]
const ENGINE_BIN: &str = "compress-engine-macos";
#[cfg(target_os = "linux")]
const ENGINE_BIN: &str = "compress-engine-linux";
#[cfg(target_os = "windows")]
const ENGINE_BIN: &str = "compress-engine-windows.exe";

/// Frontend readiness flag for close-guard.
pub struct Ready(pub AtomicBool);

/// Launch document buffered before frontend mount.
pub struct InitialFile(pub Mutex<Option<String>>);

/// Cold-start file-open queue. macOS `application:openURLs:` can arrive before
/// the webview/frontend exists (tao#1235) — buffer here, drain in `setup`, and
/// emit live to the window once it is mounted. Mirrors the Rocktier family
/// PENDING pattern used by MD / CAD Viewer.
static PENDING_OPEN: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn file_from_args() -> Option<String> {
    std::env::args_os()
        .skip(1)
        .map(std::path::PathBuf::from)
        .find(|p| p.is_file())
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn initial_file(state: tauri::State<InitialFile>) -> Option<String> {
    state.0.lock().ok().and_then(|slot| slot.clone())
}

#[tauri::command]
fn force_close(window: tauri::Window) {
    let _ = window.destroy();
}

#[tauri::command]
fn mark_ready(state: tauri::State<Ready>) {
    state.0.store(true, Ordering::Release);
}

/// Compress a single file using the native compress engine.
/// Returns JSON with original size, compressed size, ratio, and output path.
#[tauri::command]
async fn compress_file(
    app_handle: tauri::AppHandle,
    path: String,
    profile: String,
    quality: String,
    target_bytes: Option<u64>,
    keep_metadata: Option<bool>,
) -> Result<serde_json::Value, String> {
    // 漏斗 A（阶段 346）：未授权也允许压缩到缓存做预览，只有「保存」才受闸门。
    // 预览产物不落用户目录，保存动作由 save_preview 统一拦截。
    let preview = !current_license().allows_write(crate::license::enforced());
    // 阻塞调用（等待 Go 引擎子进程退出）移到 blocking 线程，避免冻结整个窗口、
    // 让页脚「取消」按钮点不到（P0-17）。前端 await invoke 契约保持不变。
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<serde_json::Value, String> {
        let exe_dir = app_handle
            .path()
            .resource_dir()
            .map(|p| p.to_path_buf())
            .or_else(|_| {
                std::env::current_exe().map(|p| p.parent().unwrap_or(Path::new(".")).to_path_buf())
            })
            .map_err(|e| e.to_string())?;

        let engine_path = exe_dir.join(ENGINE_BIN);
        if !engine_path.exists() {
            return Err(format!("compress-engine not found at {engine_path:?}"));
        }

        let preview_path: Option<PathBuf> = if preview {
            let dir = app_handle
                .path()
                .app_cache_dir()
                .map_err(|e| e.to_string())?
                .join("rocktier-preview");
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let src = Path::new(&path);
            let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("preview");
            let ext = src.extension().and_then(|s| s.to_str()).unwrap_or("");
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let name = if ext.is_empty() {
                format!("{stem}_compressed_{stamp}")
            } else {
                format!("{stem}_compressed_{stamp}.{ext}")
            };
            Some(dir.join(name))
        } else {
            None
        };

        let mut cmd = Command::new(&engine_path);
        rocktier_core::no_window(&mut cmd);
        cmd.args([
            "compress",
            "--input", &path,
            "--profile", &profile,
            "--quality", &quality,
        ]);
        if let Some(n) = target_bytes.filter(|n| *n > 0) {
            cmd.arg("--target-bytes").arg(n.to_string());
        }
        // 默认关闭：只有前端明确传 true 才给 Go 引擎加这个 flag，隐私口径不变。
        if keep_metadata.unwrap_or(false) {
            cmd.arg("--keep-metadata");
        }
        if let Some(preview_path) = &preview_path {
            cmd.arg("--output").arg(preview_path);
        }
        let output = cmd
            .output()
            .map_err(|e| format!("Failed to execute compress engine: {e}"))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Compress engine failed: {stderr}"));
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let mut result: serde_json::Value = serde_json::from_str(&stdout)
            .map_err(|e| format!("Failed to parse engine output: {e}\n{stdout}"))?;
        result["preview"] = serde_json::json!(preview);
        Ok(result)
    })
    .await
    .map_err(|e| format!("compress task failed: {e}"))?
    .inspect_err(|_| rocktier_core::diagnostics::record_error("CP_COMPRESS_FAILED", "compress failed"))?;
    Ok(result)
}

/// 漏斗 A：把预览产物保存到用户目录；这里才真正过授权闸门。
#[tauri::command]
fn save_preview(preview_path: String, original_path: String) -> Result<String, String> {
    ensure_write_allowed()?;
    let orig = Path::new(&original_path);
    let ext = orig.extension().and_then(|s| s.to_str()).unwrap_or("");
    let stem = orig.file_stem().and_then(|s| s.to_str()).unwrap_or("output");
    let name = if ext.is_empty() {
        format!("{stem}_compressed")
    } else {
        format!("{stem}_compressed.{ext}")
    };
    let dest = orig.with_file_name(name);
    std::fs::copy(&preview_path, &dest).map_err(|e| {
        rocktier_core::diagnostics::record_error("CP_SAVE_FAILED", "save preview failed");
        e.to_string()
    })?;
    let _ = std::fs::remove_file(&preview_path);
    Ok(dest.to_string_lossy().into_owned())
}

/// Get available compression profiles (e.g., "web", "print", "screen", "default").
#[tauri::command]
fn get_profiles(app_handle: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let exe_dir = app_handle
        .path()
        .resource_dir()
        .map(|p| p.to_path_buf())
        .or_else(|_| {
            std::env::current_exe().map(|p| p.parent().unwrap_or(Path::new(".")).to_path_buf())
        })
        .map_err(|e| e.to_string())?;

    let engine_path = exe_dir.join(ENGINE_BIN);
    if !engine_path.exists() {
        return Err(format!("compress-engine not found at {engine_path:?}"));
    }

    let mut cmd = Command::new(&engine_path);
    rocktier_core::no_window(&mut cmd);
    let output = cmd
        .arg("profiles")
        .output()
        .map_err(|e| format!("Failed to query profiles: {e}"))?;

    if !output.status.success() {
        return Err("Failed to query profiles".to_string());
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let result: serde_json::Value = serde_json::from_str(&stdout)
        .map_err(|e| format!("Failed to parse profiles output: {e}"))?;
    Ok(result)
}

/// Compress multiple files (batch mode).
#[tauri::command]
fn batch_compress(
    app_handle: tauri::AppHandle,
    paths: Vec<String>,
    profile: String,
    quality: String,
    target_bytes: Option<u64>,
    keep_metadata: Option<bool>,
) -> Result<serde_json::Value, String> {
    // 批量压缩同样产出新文件：受授权闸门保护（FAMILY-LICENSE.md §2「及批量入口」）。
    // 目前前端未调用本命令（走 compress_file 逐文件循环），先接好闸门防将来漏拦。
    ensure_write_allowed()?;
    let exe_dir = app_handle
        .path()
        .resource_dir()
        .map(|p| p.to_path_buf())
        .or_else(|_| {
            std::env::current_exe().map(|p| p.parent().unwrap_or(Path::new(".")).to_path_buf())
        })
        .map_err(|e| e.to_string())?;

    let engine_path = exe_dir.join(ENGINE_BIN);
    if !engine_path.exists() {
        return Err(format!("compress-engine not found at {engine_path:?}"));
    }

    let mut args = vec![
        "batch".to_string(),
        "--profile".to_string(),
        profile,
        "--quality".to_string(),
        quality,
    ];
    if let Some(n) = target_bytes.filter(|n| *n > 0) {
        args.push("--target-bytes".to_string());
        args.push(n.to_string());
    }
    if keep_metadata.unwrap_or(false) {
        args.push("--keep-metadata".to_string());
    }
    args.extend(paths.iter().map(|p| p.to_string()));

    let mut cmd = Command::new(&engine_path);
    rocktier_core::no_window(&mut cmd);
    let output = cmd
        .args(&args)
        .output()
        .map_err(|e| format!("Failed to execute batch compress: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Batch compress failed: {stderr}"));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let result: serde_json::Value = serde_json::from_str(&stdout)
        .map_err(|e| format!("Failed to parse batch output: {e}"))?;
    Ok(result)
}

/// Open a URL in the default browser (whitelist: rocktier.com + mailto).
/// Exact host match via URL parsing — a prefix check would let
/// `https://rocktier.com.evil.tld/` through.
#[tauri::command]
fn open_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let allowed = url::Url::parse(&url).is_ok_and(|u| match u.scheme() {
        "mailto" => true,
        "https" => match u.host_str() {
            Some("rocktier.com") | Some("www.rocktier.com") => true,
            // Update dialog → family Releases page. Path-scoped to our own org
            // so this cannot become "open any github.com URL".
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

/// Size of a single file in bytes — the file list shows input sizes before
/// any compression happens (first principles: know what you're shrinking).
#[tauri::command]
fn file_size(path: String) -> Result<u64, String> {
    std::fs::metadata(&path).map(|m| m.len()).map_err(|e| e.to_string())
}

/// Reveal a compressed file in Finder/Explorer — the user must be able to
/// find the output without guessing the "_compressed" naming rule.
#[tauri::command]
fn reveal_path(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener().reveal_item_in_dir(&path).map_err(|e| e.to_string())
}

/// Open a folder in Finder/Explorer (used by the run summary's
/// "open output folder"). Distinct from `reveal_path`: that one selects the
/// item inside its parent, which for a folder means you land one level up —
/// the opposite of what a button labelled "open the output folder" promises.
#[tauri::command]
fn open_dir(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

/// 引擎输出路径，复刻 Go 引擎的 outputFile()（main.go）："base_compressed" + ext。
fn compressed_output_path(input: &str) -> std::path::PathBuf {
    let p = Path::new(input);
    let ext = p
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let mut out = p.with_extension("").into_os_string();
    out.push("_compressed");
    out.push(ext);
    std::path::PathBuf::from(out)
}

/// 引擎用 os.Create 直接写输出，已有同名文件会被静默覆盖。前端在开始压缩前
/// 调用本命令，把已存在的输出路径列出来让用户确认。
#[tauri::command]
fn check_output_conflicts(paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .filter(|p| compressed_output_path(p).exists())
        .collect()
}

/// Recursively list files under a directory (used by the "Add Folder" menu
/// action). Uses `walkdir` (already a dependency) so we don't shell out.
#[tauri::command]
fn list_files(dir: String) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for entry in walkdir::WalkDir::new(&dir).into_iter().filter_map(|e| e.ok()) {
        if entry.file_type().is_file() {
            out.push(entry.path().to_string_lossy().into_owned());
        }
    }
    Ok(out)
}

/// Windows 专属「切换全屏」文案。
///
/// macOS 走 `PredefinedMenuItem::fullscreen`，标题由 AppKit 自己本地化；Windows 上
/// muda 的 fullscreen 落进 `_ => {}` 点了没反应，只能换成自定义项 `win-fullscreen`，
/// 标题就得自己翻。整块按 windows 编译，macOS 侧不留死代码。
#[cfg(target_os = "windows")]
fn fullscreen_label(lang: &str) -> &'static str {
    match lang.split(['-', '_']).next().unwrap_or("") {
        "zh" => "切换全屏",
        "ja" => "全画面表示の切り替え",
        "ko" => "전체 화면 전환",
        "de" => "Vollbild umschalten",
        "fr" => "Basculer en plein écran",
        "es" => "Alternar pantalla completa",
        "pt" => "Alternar ecrã inteiro",
        "ar" => "تبديل ملء الشاشة",
        _ => "Toggle Full Screen",
    }
}

/// Menu labels for one language.
///
/// Same approach as the other five products' menus: a struct per language
/// instead of widening the old `l(zh, en)` closure to eight arguments — with
/// eight positional string arguments, swapping `ja` and `ko` compiles cleanly
/// and silently shows the wrong language. One field per call site makes that a
/// compile error.
///
/// Unknown codes fall back to English rather than panicking, so a stale
/// `localStorage` value degrades to a usable menu.
struct MenuStrings {
    app: &'static str,
    file: &'static str,
    edit: &'static str,
    window: &'static str,
    add_files: &'static str,
    add_folder: &'static str,
    start: &'static str,
    help: &'static str,
    support: &'static str,
    website: &'static str,
    about: &'static str,
    license: &'static str,
    check_updates: &'static str,
    quit: &'static str,
}

impl MenuStrings {
    fn for_lang(lang: &str) -> Self {
        // Primary subtag, so "zh-CN" and "zh-Hans" both land on zh.
        let code = lang.split(['-', '_']).next().unwrap_or("");
        match code {
            "zh" => Self {
                app: "Rocktier Compressor", file: "文件", edit: "编辑",
                window: "窗口", add_files: "添加文件…", add_folder: "添加文件夹…",
                start: "开始压缩", help: "帮助", support: "获取支持",
                website: "访问 rocktier.com", about: "关于 Rocktier Compressor",
                check_updates: "检查更新…",
                license: "许可与激活…", quit: "退出 Rocktier Compressor",
            },
            "ja" => Self {
                app: "Rocktier Compressor", file: "ファイル", edit: "編集",
                window: "ウインドウ", add_files: "ファイルを追加…", add_folder: "フォルダーを追加…",
                start: "圧縮を開始", help: "ヘルプ", support: "サポート",
                website: "rocktier.com を開く", about: "Rocktier Compressor について",
                check_updates: "アップデートを確認…",
                license: "ライセンス…", quit: "Rocktier Compressor を終了",
            },
            "ko" => Self {
                app: "Rocktier Compressor", file: "파일", edit: "편집",
                window: "창", add_files: "파일 추가…", add_folder: "폴더 추가…",
                start: "압축 시작", help: "도움말", support: "지원 받기",
                website: "rocktier.com 방문", about: "Rocktier Compressor 정보",
                check_updates: "업데이트 확인…",
                license: "라이선스…", quit: "Rocktier Compressor 종료",
            },
            "de" => Self {
                app: "Rocktier Compressor", file: "Datei", edit: "Bearbeiten",
                window: "Fenster", add_files: "Dateien hinzufügen…", add_folder: "Ordner hinzufügen…",
                start: "Komprimieren starten", help: "Hilfe", support: "Support erhalten",
                website: "rocktier.com besuchen", about: "Über Rocktier Compressor",
                check_updates: "Nach Updates suchen…",
                license: "Lizenz…", quit: "Rocktier Compressor beenden",
            },
            "es" => Self {
                app: "Rocktier Compressor", file: "Archivo", edit: "Editar",
                window: "Ventana", add_files: "Añadir archivos…", add_folder: "Añadir carpeta…",
                start: "Empezar a comprimir", help: "Ayuda", support: "Obtener soporte",
                website: "Visitar rocktier.com", about: "Acerca de Rocktier Compressor",
                check_updates: "Buscar actualizaciones…",
                license: "Licencia…", quit: "Salir de Rocktier Compressor",
            },
            "pt" => Self {
                app: "Rocktier Compressor", file: "Arquivo", edit: "Editar",
                window: "Janela", add_files: "Adicionar arquivos…", add_folder: "Adicionar pasta…",
                start: "Iniciar compressão", help: "Ajuda", support: "Obter suporte",
                website: "Visitar rocktier.com", about: "Sobre o Rocktier Compressor",
                check_updates: "Verificar atualizações…",
                license: "Licença…", quit: "Sair do Rocktier Compressor",
            },
            "ar" => Self {
                app: "Rocktier Compressor", file: "ملف", edit: "تحرير",
                window: "نافذة", add_files: "إضافة ملفات…", add_folder: "إضافة مجلد…",
                start: "ابدأ الضغط", help: "مساعدة", support: "الحصول على الدعم",
                website: "زيارة rocktier.com", about: "حول Rocktier Compressor",
                check_updates: "التحقق من التحديثات…",
                license: "الترخيص…", quit: "إنهاء Rocktier Compressor",
            },
            // English is both the family default and the fallback.
            _ => Self {
                app: "Rocktier Compressor", file: "File", edit: "Edit",
                window: "Window", add_files: "Add Files…", add_folder: "Add Folder…",
                start: "Start Compress", help: "Help", support: "Get Support",
                website: "Visit rocktier.com", about: "About Rocktier Compressor",
                check_updates: "Check for Updates…",
                license: "License…", quit: "Quit Rocktier Compressor",
            },
        }
    }
}

#[tauri::command]
fn build_menu(app: tauri::AppHandle, lang: String) -> Result<(), String> {
    let m = MenuStrings::for_lang(&lang);
    let ml = rocktier_core::menu_labels::MenuLabels::for_lang(&lang);

    let add_i = MenuItem::with_id(&app, "add", m.add_files, true, Some("CmdOrCtrl+O"))
        .map_err(|e| e.to_string())?;
    let add_folder_i = MenuItem::with_id(&app, "add-folder", m.add_folder, true, Some("CmdOrCtrl+Shift+O"))
        .map_err(|e| e.to_string())?;
    let compress_i = MenuItem::with_id(&app, "compress", m.start, true, Some("CmdOrCtrl+Return"))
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
            // Windows 上 muda 的 hide_others/show_all 落进 `_ => {}` 点了无反应、
            // hide 是 SW_HIDE 窗口消失召不回（findings D-42）——仅 macOS 显示这三项。
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::hide(&app, Some(ml.hide)).map_err(|e| e.to_string())?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::hide_others(&app, Some(ml.hide_others)).map_err(|e| e.to_string())?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::show_all(&app, Some(ml.show_all)).map_err(|e| e.to_string())?,
            &PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?,
            // 不用 PredefinedMenuItem::quit：它绕过 CloseRequested 守卫（macOS 走
            // terminate:、Windows 走 PostQuitMessage），压缩进行中点「退出」会直接退，
            // 正在写的输出文件留下残包。改为自定义项 → on_menu_event 里 window.close()，
            // 复用「压缩中先问一句」那条已被验证的通道（与 Markdown / Write 同形）。
            &MenuItem::with_id(&app, "quit", m.quit, true, rocktier_core::shortcuts::quit_accelerator(cfg!(target_os = "windows")))
                .map_err(|e| e.to_string())?,
        ],
    ).map_err(|e| e.to_string())?;

    let file_menu = Submenu::with_items(
        &app,
        m.file,
        true,
        &[
            &add_i,
            &add_folder_i,
            &PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?,
            &compress_i,
            &PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?,
            &PredefinedMenuItem::close_window(&app, Some(ml.close_window)).map_err(|e| e.to_string())?,
        ],
    ).map_err(|e| e.to_string())?;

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
            &PredefinedMenuItem::select_all(&app, Some(ml.select_all)).map_err(|e| e.to_string())?,
        ],
    ).map_err(|e| e.to_string())?;

    /* 这里原本还有一个 View 菜单，内容只有 fullscreen —— 与下面 Window 菜单里的同一项
       重复登记（macOS 两份 PredefinedMenuItem::fullscreen，Windows 两份同 id 的
       win-fullscreen，点哪个都一样，纯冗余）。家族另外七款都把全屏放 Window，View
       留给「查找 / 侧栏 / 主题」，而 Compressor 这三样都没有（主题是工具栏按钮），
       View 是个空壳，删掉即与家族同形。 */
    let window_menu = Submenu::with_items(
        &app,
        m.window,
        true,
        &[
            #[cfg(target_os = "windows")]
            &MenuItem::with_id(&app, "win-minimize", ml.minimize, true, None::<&str>).map_err(|e| e.to_string())?,
            #[cfg(not(target_os = "windows"))]
            &PredefinedMenuItem::minimize(&app, Some(ml.minimize)).map_err(|e| e.to_string())?,
            &PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?,
            // macOS 原生全屏有效；Windows 上 muda 的 fullscreen 落进 `_ => {}` 点了
            // 没反应，改用自定义 win-fullscreen，由 on_menu_event 调 set_fullscreen。
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::fullscreen(&app, Some(ml.fullscreen)).map_err(|e| e.to_string())?,
            #[cfg(target_os = "windows")]
            &MenuItem::with_id(&app, "win-fullscreen", fullscreen_label(&lang), true, None::<&str>).map_err(|e| e.to_string())?,
        ],
    ).map_err(|e| e.to_string())?;

    /* 商店渠道不出 Help 菜单，与 Pic2WebP / OCR 同形（两仓已过商店审核）：
       「检查更新」是应用外更新入口（Apple 2.4.5(vii) / 微软 10.8.2、10.8.4），
       「官方网站」会把用户引向应用外购买（Apple 3.1.1），「授权」是自研付费墙入口
       （enforced() 在 store 渠道已恒 false，入口一并撤掉）。准则 §18.6 第 6 条与
       §19 第 4 条要求这几项都不出现 —— 只把 enforced() 置 false 不够。
       直发轨保持原样。运行时未抓包验证，只做静态可达性判定（D-131）。 */
    let help_menu = if crate::license::channel() == "direct" {
        // 检查更新：只 emit "check-updates"，联网由前端 services/updates.ts 做。
        let update_i = MenuItem::with_id(&app, "check-updates", m.check_updates, true, None::<&str>)
            .map_err(|e| e.to_string())?;
        // 购买页上写着"打开应用 → License → 输入激活码"，所以应用里必须真有一个能到
        // 那儿的入口（授权胶囊在已激活/商店版下会隐藏，帮助菜单是常驻入口）。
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
                &[&update_i, &license_i, &site_i, &support_i, &diag_i],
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

    // 注意：这里**不要**注册菜单事件监听。本函数会被反复调用（启动建一次 +
    // 前端挂载后按语言重建 + 每次切语言再重建），而 Tauri v2 的 on_menu_event
    // 是**累加**监听器（`global_event_listeners` / `event_listeners` 是集合，
    // 派发时挨个调用）：重建 N 次后点一下会触发 N 次 —— 「添加文件」连开 N 个
    // 对话框、「压缩」跑 N 遍。监听统一挂在 run() 的 Builder 上，只注册一次。
    Ok(())
}

#[tauri::command]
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
        // 菜单事件 → 前端动作链（其余八款产品同款写法）。只在这里注册一次：
        // 不能放进 build_menu，那个函数每次重建菜单都会被调用，监听器会累加。
        .on_menu_event(|app, event| {
            // 菜单「退出」走窗口关闭，而不是 app.exit：后者绕过 CloseRequested 守卫，
            // 压缩进行中会连问都不问就退。取不到窗口时用 app.exit 兜底，保证不是死键。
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
                rocktier_core::export_diagnostics!(app, "Rocktier Compressor");
                return;
            }
            // Windows 真全屏（替代 muda 在 Win 上无效的 PredefinedMenuItem::fullscreen）
            if event.id().as_ref() == "win-fullscreen" {
                if let Some(win) = app.webview_windows().values().next().cloned() {
                    let _ = win.set_fullscreen(!win.is_fullscreen().unwrap_or(false));
                }
                return;
            }
            // Windows Minimize 用自定义项：预置项在 Windows 会渲染出无效的 Ctrl+M
            if event.id().as_ref() == "win-minimize" {
                if let Some(win) = app.webview_windows().values().next().cloned() {
                    let _ = win.minimize();
                }
                return;
            }
            let _ = app.emit("menu-action", event.id().as_ref());
        })
        .plugin(tauri_plugin_dialog::init())
        // 2026-11-25：窗口尺寸/位置记忆（8 款此前全缺，HIG 清单一条）。
        .plugin(tauri_plugin_window_state::Builder::default().build())
        // 单实例（2026-12-02）：Windows 上二次启动共用同一个 EBWebView 用户目录，
        // 第二个 WebView2 起不来 —— 窗口停在 160x28、JS 不执行、四种关窗方式全失效。
        // 与 cad-viewer / pic2webp 同款：argv 转交已运行实例并唤到前台。
        // argv 里带的文件转交给已运行实例（前端已有 opened-file / open-file 监听）。
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
            // 第二实例带来的文件：写进 InitialFile（与冷启动同一槽），再发事件让已挂载的
            // 前端接住。此前只唤前台、不接管 argv，双击文件等于没反应（2026-12-02 补）。
            let handed = argv
                .iter()
                .skip(1)
                .find(|a| std::path::Path::new(a.as_str()).is_file())
                .cloned();
            if let Some(path) = handed {
                if let Some(state) = app.try_state::<InitialFile>() {
                    *state.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(path.clone());
                }
                let _ = app.emit("opened-file", path);
            }
        }))
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        // 刻意不注册 updater 插件：更新只做「告诉你有新版本 + 给下载页链接」
        // （src/services/updates.ts），不做静默下载自替换 —— 既符合「除非你要求
        // 不联网」的承诺，也免掉每款产品一套签名密钥。
        // ⚠️ 这里和 tauri.conf.json 的 plugins.updater 必须同生同死：配置段删了
        // 而插件还注册，Tauri 会反序列化到 null 直接 panic，应用起不来
        // （v0.1.9 双击无反应就是这个原因）。要恢复自动更新，两边一起加回来。
        .setup(|app| {
            let handle = app.handle().to_owned();
            let initial = {
                let mut q = PENDING_OPEN.lock().unwrap();
                let first = q.drain(..).next();
                first.or_else(file_from_args)
            };
            app.manage(InitialFile(Mutex::new(initial)));
            app.manage(Ready(AtomicBool::new(false)));
            // MAS 渠道预热 StoreKit 授权缓存（其余渠道内部自行跳过）。
            crate::license::warm_mas_cache();
            // 授权状态的落盘目录。取不到就留空，current_license() 会按"不拦截"处理
            // —— 宁可少拦一次，也不能因为一个目录取不到把用户锁在外面（与 PDF/MD 同款）。
            if let Ok(dir) = app.path().app_data_dir() {
                rocktier_core::diagnostics::install_panic_hook(dir.clone());
                init_license_dir(dir);
            }
            init_app_handle(handle.clone());
            let _ = build_default_menu(handle);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Family-standard close-guard: intercept only after the frontend
                // has mounted (mark_ready). Before that, let the window close
                // normally so a failed startup can't leave a zombie window.
                let ready = window.state::<Ready>().0.load(Ordering::Acquire);
                if !ready {
                    return;
                }
                api.prevent_close();
                let _ = window.emit("app-close-requested", ());
            }
        })
        .invoke_handler(tauri::generate_handler![
            record_client_error,
            request_app_review,
            compress_file,
            save_preview,
            get_profiles,
            batch_compress,
            list_files,
            reveal_path,
            open_dir,
            file_size,
            check_output_conflicts,
            build_menu,
            initial_file,
            force_close,
            mark_ready,
            open_url,
            license_status,
            mas_purchase,
            mas_restore,
            clear_receipt,
            report_machine_fingerprint,
            store_receipt,
            generate_thumbnail,
            sample_image,
            share::share_items,
        ]);

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_app_handle, _event| {
        // Cold/hot-start file-open (macOS application:openURLs: → RunEvent::Opened).
        // On hot start the window exists, so emit straight to the UI; in both
        // cases buffer into PENDING_OPEN so setup can drain it on cold start.
        //
        // The `Opened` variant itself is cfg-gated to macOS upstream — without
        // this gate Windows builds fail with "no variant named `Opened`".
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = _event {
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    let p = path.to_string_lossy().into_owned();
                    if let Some(w) = _app_handle.get_webview_window("main") {
                        let _ = w.emit("opened-file", p.clone());
                    }
                    if let Ok(mut q) = PENDING_OPEN.lock() {
                        q.push(p);
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 验收（FAMILY-LICENSE.md §6）：把试用起始时间改到 30 天前，写命令的闸门
    /// `ensure_write_allowed` 的行为必须与 `ENFORCE` 开关一致 ——
    /// `ENFORCE=true`（官网上架可购后）：必须拦下并返回 `LICENSE_EXPIRED`；
    /// `ENFORCE=false`（当前，B.9-2 官网尚不可购）：只记账不拦人，恒放行。
    /// 构造法照 MD 模板：直接往状态目录里写起始时间戳。
    #[test]
    fn the_write_gate_behaves_according_to_the_enforce_switch() {
        let dir = std::env::temp_dir().join(format!("rt-co-license-gate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // LICENSE_DIR 是进程级单例：本测试是唯一设置它的测试。若将来有人加第二条，
        // 后到的 set 会失败 —— 那时合并两条测试，不要让闸门测试静默跑偏。
        if LICENSE_DIR.set(dir.clone()).is_err() {
            panic!("LICENSE_DIR 已被其他测试设置，闸门测试无法控制状态目录");
        }

        // 试用期第一天：无论开关如何都放行。
        let now = now_secs();
        // 文件名即 license.rs 的 STATE_FILE（模块私有常量，这里按值写）。
        std::fs::write(dir.join("state.bin"), now.to_string()).unwrap();
        assert_eq!(ensure_write_allowed(), Ok(()), "试用期内写操作必须放行");

        // 把试用起始时间改到 30 天前：状态 = Expired。
        std::fs::write(dir.join("state.bin"), (now - 30 * 86_400).to_string()).unwrap();
        if license::ENFORCE {
            let err = ensure_write_allowed().unwrap_err();
            assert!(
                err.contains("LICENSE_EXPIRED"),
                "过期后写操作应返回 LICENSE_EXPIRED，实际为 {err}"
            );
        } else {
            // B.9-2：Compressor 官网尚不可购，闸门只记账不拦人。
            assert_eq!(
                ensure_write_allowed(),
                Ok(()),
                "ENFORCE=false 时过期也必须放行（官网上架可购后随开关自动收紧）"
            );
        }

        let _ = std::fs::remove_dir_all(&dir);
    }
}
