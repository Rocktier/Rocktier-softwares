use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use serde::Serialize;
use tauri_plugin_opener::OpenerExt;
use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Emitter, Manager, WindowEvent};

// 授权：试用状态与回执验签（单一来源 docs/rocktier/license.rs，规程 FAMILY-LICENSE.md）。
// 写命令的拦截在下方 ensure_write_allowed，界面在 LicenseDialog。
/// 家族内唯一的产品标识，用作试用记录的副存储命名空间。
///
/// 必须与 `tauri.conf.json` 的 `bundle.identifier` 逐字一致 ——
/// 副存储按它分文件，改了会导致老用户的试用记录读不到（等于白送 7 天）。
/// 改动时两处必须同步。
pub const APP_KEY: &str = "Rocktier.RocktierMarkdown";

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
/// 参数，而它也不是业务状态，读它不需要与文档状态同步。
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
/// 就是一道缝；命令层是所有写操作的必经之路。Markdown 的写命令只有三个
/// （save_document / print_doc / save_paste_image），读操作一律不拦。
///
/// 错误码固定为 `LICENSE_EXPIRED`，前端凭它弹购买/激活框。
fn ensure_write_allowed() -> Result<(), String> {
    if current_license().allows_write(crate::license::enforced()) {
        return Ok(());
    }
    // 让界面主动知道"被拦下了"，而不是在每个动作的 catch 里各判一次错误码 ——
    // 那种写法漏掉一处，用户看到的就只是一个没有解释的失败。
    if let Some(app) = APP_HANDLE.get() {
        let _ = tauri::Emitter::emit(app, "license-expired", ());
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
    /// 仅 `licensed` 时有值（`MD` 单品 / `FL` 全家桶）。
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

/// 供界面展示：剩余试用天数 / 是否已激活 / 当前渠道。
///
/// ⚠️ 不能加 `pub`：MD 的命令都定义在 crate 根（lib.rs），而 `#[tauri::command]` 对
/// `pub` 命令会生成 `#[macro_export]`，宏被提升到 crate 根后与本地定义同名冲突
/// （E0255）。PDF 不踩这一点是因为它的命令在子模块 `commands` 里。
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

/// 前端完成初始化（关窗确认监听器已注册）后置位。
/// 之前无条件拦截关窗：若前端尚未就绪或 JS 已崩溃，窗口将永远关不掉。
pub struct Ready(pub AtomicBool);

/// 关窗看门狗状态（复审 F5）：就绪后若 JS 崩溃 / 事件循环卡死，
/// 监听器已死但 prevent_close 依旧生效 → 僵尸窗口回归。
/// 前端收到 app-close-requested 后立即调用 close_ack 证明自己存活；
/// 看门狗只在"已请求但 10s 内无 ack"时才强制销毁窗口。
pub struct CloseWatch {
    pub requested: AtomicU64,
    pub acked: AtomicU64,
}

/// 启动时要打开的文档路径，由操作系统传入：
/// - Windows / Linux：文件关联注册的打开命令是 `"app.exe" "%1"`，路径在 argv 里；
/// - macOS / iOS：走 `RunEvent::Opened` 事件（见 `run()`）。冷启动时该事件可能早于
///   前端挂载，所以先缓冲在这里，前端挂载后再用 `initial_file` 拉取。
pub struct InitialFile(pub Mutex<Option<String>>);

/// 启动期到达的文档队列（tao#1235：冷启动时 `application:openURLs:` 早于
/// setup/托管状态，`try_state` 拿不到任何东西，必须在进程级静态里排队，
/// setup 完成后再搬进 `InitialFile`。Chromium 的 `_startupComplete` 同款）。
static PENDING_DOCS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// 与前端 `MARKDOWN_EXTS` 保持一致。只关联 Markdown 家族：把 txt/text 也抢过来
/// 会顶掉记事本等既有关联，且资源管理器「类型」列会被污染成 Markdown。
const MARKDOWN_EXTS: [&str; 8] = [
    "md", "markdown", "mdown", "mkd", "mkdn", "mdwn", "mdtxt", "mdtext",
];

fn is_markdown_path(path: &std::path::Path) -> bool {
    if !path.is_file() {
        return false;
    }
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) => MARKDOWN_EXTS.contains(&ext.to_ascii_lowercase().as_str()),
        None => false,
    }
}

/// 取命令行里第一个真实存在的 Markdown 文件。
/// 更新器开关等其它参数会被 is_markdown_path 自然过滤掉。
fn file_from_args() -> Option<String> {
    std::env::args_os()
        .skip(1)
        .map(std::path::PathBuf::from)
        .find(|p| is_markdown_path(p))
        .map(|p| p.to_string_lossy().into_owned())
}

/// 前端挂载后询问「启动时是否带了文档」。
/// 刻意只 clone 不 take：React StrictMode 在 dev 下会把 effect 跑两遍，
/// take 会让第二次调用拿到 None，启动文件就被丢掉了。
#[tauri::command]
fn initial_file(state: tauri::State<InitialFile>) -> Option<String> {
    state.0.lock().ok().and_then(|slot| slot.clone())
}

/// Destroys the main window without re-triggering CloseRequested.
/// The frontend calls this after the user confirms discarding changes.
#[tauri::command]
fn force_close(window: tauri::Window) {
    let _ = window.destroy();
}

/// 弹出系统打印面板（用户可选"存储为 PDF"完成导出）。
/// 根因修复：WKWebView 对 JS 的 window.print() 是静默 no-op，
/// 必须从原生侧调用 wry 的 printOperationWithPrintInfo。
// 导出会产出新文件：受授权闸门保护（FAMILY-LICENSE.md §2）。
#[tauri::command]
fn print_doc(webview: tauri::WebviewWindow) -> Result<(), String> {
    ensure_write_allowed()?;
    webview.print().map_err(|e| e.to_string())
}

/// 前端在注册完 app-close-requested 监听后调用，启用"拦截关窗"流程。
#[tauri::command]
fn mark_ready(state: tauri::State<Ready>) {
    state.0.store(true, Ordering::Release);
}

/// 前端收到 app-close-requested 后立刻调用：证明 JS 事件循环存活。
/// 用户此时可能正停在"未保存更改"确认弹窗上思考，看门狗不得强杀。
#[tauri::command]
fn close_ack(state: tauri::State<CloseWatch>) {
    let req = state.requested.load(Ordering::Acquire);
    state.acked.store(req, Ordering::Release);
}

/// Returns the current git branch for a directory, or null if not a repo.
/// Lightweight: runs `git rev-parse --abbrev-ref HEAD` without extra deps.
#[tauri::command]
fn git_branch(dir: String) -> Option<String> {
    let output = with_scoped(std::path::Path::new(&dir), || {
        let mut cmd = Command::new("git");
        rocktier_core::no_window(&mut cmd);
        cmd.args(["rev-parse", "--abbrev-ref", "HEAD"])
            .current_dir(&dir)
            .output()
            .ok()
    })?;
    if output.status.success() {
        Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        None
    }
}

/// 短 hash：加入恢复文件名，避免 safe_name 把 `/ \ :` 替换为 `_` 后
/// `/a/b.md` 与 `x/a_b.md` 落到同一个文件互相覆盖（复审 F8）。
fn short_hash(s: &str) -> String {
    let mut h = DefaultHasher::new();
    s.hash(&mut h);
    format!("{:08x}", h.finish() as u32)
}

#[cfg(desktop)]
fn recovery_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("recovery");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn recovery_file_name(path: &str) -> String {
    let safe_name = path.replace(['/', '\\', ':'], "_");
    format!("{}-{}.json", safe_name, short_hash(path))
}

#[derive(Serialize)]
struct RecoveryEntry {
    path: String,
    content: String,
    modified_ms: u64,
}

/// Writes a recovery file (JSON, embedding the original path) to the app's
/// data directory for crash recovery.
#[tauri::command]
#[cfg(desktop)]
fn save_recovery(app: tauri::AppHandle, path: String, content: String) -> Result<(), String> {
    let dir = recovery_dir(&app)?;
    let file = dir.join(recovery_file_name(&path));
    let payload = serde_json::json!({ "path": path, "content": content });
    // 原子写：fs::write 先 truncate 再写，崩溃落在两步之间会把旧草稿和新草稿一起毁掉，
    // 正是恢复机制要防的场景。改为写临时文件后 rename（同分区原子）。
    let tmp = dir.join(format!("{}.tmp", recovery_file_name(&path)));
    {
        use std::io::Write as _;
        let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        f.write_all(payload.to_string().as_bytes()).map_err(|e| e.to_string())?;
        // Without fsync the rename only publishes the name; the bytes may still be
        // in the page cache, so a power loss can leave a zero-length draft — the
        // recovery mechanism destroying the very thing it exists to protect.
        f.sync_all().map_err(|e| e.to_string())?;
    }
    match std::fs::rename(&tmp, &file) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(e.to_string())
        }
    }
}

/// 原子写：同目录临时文件 + rename。
///
/// The fs plugin's `writeTextFile` truncates the target in place, so a crash, a
/// full disk or a permission error halfway through destroys the user's original
/// document — the one file an editor must never damage. Recovery drafts already
/// used this pattern (see `save_recovery`); actual user documents did not.
fn write_atomic(target: &std::path::Path, content: &str) -> std::io::Result<()> {
    let dir = target.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid path")
    })?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid file name")
        })?;
    // Dotted temp name so a leftover never looks like the document itself, and
    // so a crash mid-write leaves the original untouched. The PID alone is not
    // enough: it is constant for the life of the process, so two saves racing
    // (holding Cmd+S twice) would share one temp name and truncate each other.
    // A per-process sequence number makes every write its own file.
    let tmp = dir.join(format!(
        ".{}.{}.{}.tmp",
        name,
        std::process::id(),
        TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    ));
    {
        use std::io::Write as _;
        let mut f = std::fs::File::create(&tmp)?;
        // rename() only publishes the name; without the sync the bytes may still
        // be in the page cache, and a power loss leaves a zero-length document.
        if let Err(e) = f.write_all(content.as_bytes()).and_then(|_| f.sync_all()) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
    }
    if let Err(e) = std::fs::rename(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    // Persist the rename itself, so the directory entry survives a crash too.
    #[cfg(unix)]
    {
        if let Ok(d) = std::fs::File::open(dir) {
            let _ = d.sync_all();
        }
    }
    Ok(())
}

/// 先试原子写；被内核拒了再退回直接写。
///
/// 为什么需要这条退路：Mac App Store 版跑在 App Sandbox 里，保存面板给的是
/// **用户选中的那个文件**的读写授权，不是整个目录。于是「在目标文件旁边新建
/// 一个 .tmp 再 rename」会被拒（EPERM），而直接写目标文件是允许的 ——
/// 1.0.26 就是这样被拒的（Guideline 2.1(a)：`Save failed: unable to write file`）。
/// 退路丢掉的是原子性，换来的是「能保存」；对编辑器来说后者是底线。
fn write_with_fallback<F>(target: &std::path::Path, content: &str, atomic: F) -> std::io::Result<()>
where
    F: FnOnce(&std::path::Path, &str) -> std::io::Result<()>,
{
    match atomic(target, content) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            std::fs::write(target, content)
        }
        Err(e) => Err(e),
    }
}

/// App Store（沙盒）构建里，打开/保存面板选中的路径在沙盒容器之外，直接
/// std::fs 读写会 EPERM——Apple 审核复现的 2.1(a)「Save 报错」即此。面板授予
/// 的是安全作用域资源，读写前后必须 start/stopAccessingSecurityScopedResource；
/// 对非面板路径（应用容器内等）该调用返回 false，是无害的空操作。
#[cfg(target_os = "macos")]
fn with_scoped<T>(path: &std::path::Path, f: impl FnOnce() -> T) -> T {
    use objc2_foundation::{NSURL, NSString};
    let url = NSURL::fileURLWithPath_isDirectory_relativeToURL(
        &NSString::from_str(&path.to_string_lossy()),
        false,
        None,
    );
    // SAFETY: 仅影响本进程对沙盒扩展的持有状态，无内存安全问题。
    let scoped = unsafe { url.startAccessingSecurityScopedResource() };
    let out = f();
    if scoped {
        unsafe { url.stopAccessingSecurityScopedResource() };
    }
    out
}

#[cfg(not(target_os = "macos"))]
fn with_scoped<T>(path: &std::path::Path, f: impl FnOnce() -> T) -> T {
    let _ = path;
    f()
}

/* ── 安全作用域书签（准则 §二十二 第 5 条）────────────────────────────
 *
 * 为什么需要：沙盒版只记绝对路径，重启后系统不再给这个进程任何授权，
 * 于是「最近打开」的每一条都点不开（D-152 之前的诚实降级只是把失败说清楚）。
 * 书签是系统给的凭据，路径变了也能解回原文件 —— 它同时修好了「文件被移动」。
 *
 * 为什么不缓存解出来的 NSURL：那需要把它塞进跨线程状态，而 objc2 的 Retained
 * 默认不是 Send。每次读写重解一次书签的代价是微秒级，换掉一个 unsafe Send 包装
 * 很划算。
 */

/// 把书签解成路径并取得作用域，再把 f 跑在**解出来的**路径上。
///
/// 书签缺失或解析失败时退回按原路径的旧行为 —— 直发版与 Windows 走的就是这条路，
/// 行为与改动前逐字一致。
#[cfg(target_os = "macos")]
fn with_scope<T>(
    path: &std::path::Path,
    bookmark: Option<&str>,
    f: impl FnOnce(&std::path::Path) -> T,
) -> T {
    if let Some(token) = bookmark {
        // FnOnce 只能被调用一次，而两条路径（书签 / 退回路径）互斥。
        // 用 Option 保管它，谁来执行谁 take —— 这样不需要给调用方加 Clone 约束。
        let mut f = Some(f);
        let done = with_bookmark_url(token, |url| {
            let run = f.take().expect("书签分支只会执行一次");
            // SAFETY: 仅改变本进程对该 URL 的作用域持有状态，无内存安全问题。
            let scoped = unsafe { url.startAccessingSecurityScopedResource() };
            let resolved = url
                .path()
                .map(|p| std::path::PathBuf::from(p.to_string()))
                .unwrap_or_else(|| path.to_path_buf());
            let out = run(&resolved);
            if scoped {
                unsafe { url.stopAccessingSecurityScopedResource() };
            }
            out
        });
        match (done, f) {
            (Some(out), _) => return out,
            (None, Some(run)) => return with_scoped(path, || run(path)),
            (None, None) => unreachable!("书签未解析成功却已消费闭包"),
        }
    }
    with_scoped(path, || f(path))
}

#[cfg(not(target_os = "macos"))]
fn with_scope<T>(
    path: &std::path::Path,
    bookmark: Option<&str>,
    f: impl FnOnce(&std::path::Path) -> T,
) -> T {
    let _ = bookmark;
    with_scoped(path, || f(path))
}

/// base64 书签 → 解出来的 NSURL，交给调用方在作用域内做事。
///
/// 之所以不把 NSURL 返回出去：`Retained<NSURL>` 要跨函数存活就得进状态，
/// 而 objc2 的 Retained 默认不是 Send。回调形态让 URL 的生命周期收在一个栈帧里。
#[cfg(target_os = "macos")]
fn with_bookmark_url<T>(
    token: &str,
    f: impl FnOnce(&objc2_foundation::NSURL) -> T,
) -> Option<T> {
    use base64::Engine as _;
    use objc2_foundation::{NSData, NSURL, NSURLBookmarkResolutionOptions};

    let bytes = base64::engine::general_purpose::STANDARD.decode(token).ok()?;
    if bytes.is_empty() {
        return None;
    }
    // SAFETY: 指针与长度来自同一个 Vec<u8>；NSData 会复制一份再持有。
    let data = unsafe {
        NSData::dataWithBytes_length(bytes.as_ptr() as *const std::ffi::c_void, bytes.len())
    };
    // SAFETY: 第 4 参传 null 表示不关心 stale 标志，这正是文档允许的用法。
    let resolve = |options| unsafe {
        NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
            &data,
            options,
            None,
            std::ptr::null_mut(),
        )
    };
    // 带作用域的解法优先；普通书签（非沙盒进程生成的那种）在带作用域的方式下
    // 可能解不出来，那就退回不带作用域的解 —— 路径照样能拿到。
    let resolved = resolve(NSURLBookmarkResolutionOptions::WithSecurityScope)
        .or_else(|_| resolve(NSURLBookmarkResolutionOptions(0)));
    resolved.ok().map(|url| f(&url))
}

/// 为一个已在磁盘上存在的路径生成书签（base64）。沙盒外也能生成，只是用不上作用域。
#[tauri::command]
#[cfg(desktop)]
fn bookmark_create(path: String) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::{
            NSDataBase64EncodingOptions, NSString, NSURL, NSURLBookmarkCreationOptions,
        };

        let url = NSURL::fileURLWithPath_isDirectory_relativeToURL(
            &NSString::from_str(&path),
            false,
            None,
        );
        // 先要带作用域的那种：只有它能让沙盒版重启后仍有权限。
        // 但非沙盒进程（直发版、本机单测）生成带作用域的失败 —— 系统回
        // 「The file couldn't be opened.」—— 那就退回普通书签：它不解权限，
        // 仍能跟踪文件被移动/改名。两者都失败才算真失败。
        let scoped = url.bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
            NSURLBookmarkCreationOptions::WithSecurityScope,
            None,
            None,
        );
        let data = match scoped {
            Ok(data) => data,
            Err(_) => url
                .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
                    NSURLBookmarkCreationOptions(0),
                    None,
                    None,
                )
                .map_err(|e| e.localizedDescription().to_string())?,
        };
        Ok(data
            .base64EncodedStringWithOptions(NSDataBase64EncodingOptions(0))
            .to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("security-scoped bookmarks are macOS only".to_string())
    }
}

/// 书签 → 当前路径。文件被移动过时返回新位置；失效能解时返回 Err，由前端降级。
#[tauri::command]
#[cfg(desktop)]
fn bookmark_resolve(bookmark: String) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let path = with_bookmark_url(&bookmark, |url| {
            // SAFETY: 只改变本进程对该 URL 的作用域持有状态。
            let scoped = unsafe { url.startAccessingSecurityScopedResource() };
            let p = url.path().map(|s| s.to_string());
            if scoped {
                unsafe { url.stopAccessingSecurityScopedResource() };
            }
            p
        })
        .ok_or_else(|| "bookmark could not be resolved".to_string())?;
        path.ok_or_else(|| "bookmark resolved to a non-file URL".to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = bookmark;
        Err("security-scoped bookmarks are macOS only".to_string())
    }
}

#[tauri::command]
#[cfg(desktop)]
fn save_document(path: String, content: String, bookmark: Option<String>) -> Result<(), String> {
    // 保存是本应用最核心的写操作：受授权闸门保护（FAMILY-LICENSE.md §2）。
    ensure_write_allowed()?;
    let target = std::path::PathBuf::from(&path);
    // 错误带上目标路径与 errno：前端原来把任何失败都显示成一句「无法写入文件」，
    // 审核员与用户都拿不到线索，我们也没法从截图里判断是权限、是只读盘还是别
    // 的什么。
    with_scope(&target, bookmark.as_deref(), |resolved| {
        write_with_fallback(resolved, &content, write_atomic)
    })
    .map_err(|e| {
        rocktier_core::diagnostics::record_error("MD_SAVE_FAILED", "document save failed");
        format!("{}: {}", target.display(), e)
    })
}

/// 打开面板选中文件的读取（沙盒下需安全作用域，见 with_scoped）。
/// NOT_FOUND 单独返回，前端据以区分「文件不存在」与「读不了」。
#[tauri::command]
#[cfg(desktop)]
fn read_document(path: String, bookmark: Option<String>) -> Result<String, String> {
    let target = std::path::PathBuf::from(&path);
    with_scope(&target, bookmark.as_deref(), |resolved| {
        std::fs::read_to_string(resolved)
    })
    .map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            rocktier_core::diagnostics::record_error("MD_READ_NOT_FOUND", "document not found");
            "NOT_FOUND".to_string()
        } else {
            rocktier_core::diagnostics::record_error("MD_READ_FAILED", "document read failed");
            format!("{}: {}", target.display(), e)
        }
    })
}

/// 面板路径的存在性探测（沙盒下 JS 侧 exists() 会因无权限误报 false）。
#[tauri::command]
#[cfg(desktop)]
fn path_exists(path: String, bookmark: Option<String>) -> bool {
    let target = std::path::PathBuf::from(&path);
    with_scope(&target, bookmark.as_deref(), |resolved| resolved.exists())
}

/// Makes each concurrent save write to its own temp file. See `save_document`.
static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Lists all recovery drafts, newest first. Frontend offers restore on launch.
#[tauri::command]
#[cfg(desktop)]
fn list_recovery(app: tauri::AppHandle) -> Result<Vec<RecoveryEntry>, String> {
    let dir = recovery_dir(&app)?;
    let mut out: Vec<RecoveryEntry> = Vec::new();
    let entries = match std::fs::read_dir(&dir) {
        Ok(e) => e,
        Err(_) => return Ok(out),
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&p) else {
            continue;
        };
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        let (Some(path), Some(content)) = (v["path"].as_str(), v["content"].as_str()) else {
            continue;
        };
        let modified_ms = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        out.push(RecoveryEntry {
            path: path.to_string(),
            content: content.to_string(),
            modified_ms,
        });
    }
    out.sort_by_key(|e| std::cmp::Reverse(e.modified_ms));
    Ok(out)
}

/// Deletes the recovery draft for a path (after restore or explicit discard).
#[tauri::command]
#[cfg(desktop)]
fn clear_recovery(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let dir = recovery_dir(&app)?;
    let file = dir.join(recovery_file_name(&path));
    if file.exists() {
        std::fs::remove_file(&file).map_err(|e| e.to_string())?;
    }
    Ok(())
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

/// 构建原生应用菜单（对齐 macOS 优秀编辑器的惯例：文件/编辑/显示/窗口）。
/// 由前端在挂载后按当前 UI 语言调用，语言切换时可重建。
/// 自定义项的点击经 on_menu_event 转成 "menu-action" 事件发给前端；
/// 预定义项（撤销/拷贝/粘贴/最小化等）由系统自动本地化并自带快捷键。
fn build_app_menu(app: &tauri::AppHandle, lang: &str) -> tauri::Result<()> {
    let m = MenuStrings::for_lang(lang);
    let ml = rocktier_core::menu_labels::MenuLabels::for_lang(lang);

    let new_i = MenuItem::with_id(app, "new", m.new, true, Some("CmdOrCtrl+N"))?;
    let open_i = MenuItem::with_id(app, "open", m.open, true, Some("CmdOrCtrl+O"))?;
    let save_i = MenuItem::with_id(app, "save", m.save, true, Some("CmdOrCtrl+S"))?;
    let save_as_i = MenuItem::with_id(
        app,
        "save-as",
        m.save_as,
        true,
        Some("CmdOrCtrl+Shift+S"),
    )?;
    let export_i = MenuItem::with_id(
        app,
        "export-pdf",
        m.export_pdf,
        true,
        Some("CmdOrCtrl+Shift+P"),
    )?;
    // 单文件 HTML 导出不设快捷键：⌘⇧P 已被 PDF 占用，而两者都不该
    // 因为「顺手加一个组合键」在将来撞上系统快捷键。
    let export_html_i = MenuItem::with_id(
        app,
        "export-html",
        m.export_html,
        true,
        None::<&str>,
    )?;

    let app_menu = Submenu::with_items(
        app,
        "Rocktier Markdown",
        true,
        &[
            &PredefinedMenuItem::about(
                app,
                Some(m.about),
                                Some(AboutMetadata {
                    version: Some(env!("CARGO_PKG_VERSION").to_string()),
                    copyright: Some("Copyright 2026 Rocktier".to_string()),
                    ..Default::default()
                }),
            )?,
            &PredefinedMenuItem::separator(app)?,
            // Windows 上 muda 的 hide_others 落进 `_ => {}` 点了无反应、hide 是
            // SW_HIDE 窗口消失召不回（findings D-42）——仅 macOS 显示这两项。
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::hide(app, Some(ml.hide))?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::hide_others(app, Some(ml.hide_others))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", m.quit, true, rocktier_core::shortcuts::quit_accelerator(cfg!(target_os = "windows")))?,
        ],
    )?;

    let file_menu = Submenu::with_items(
        app,
        m.file,
        true,
        &[
            &new_i,
            &open_i,
            &PredefinedMenuItem::separator(app)?,
            &save_i,
            &save_as_i,
            &PredefinedMenuItem::separator(app)?,
            &export_i,
            &export_html_i,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, Some(ml.close_window))?,
        ],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        m.edit,
        true,
        &[
            &PredefinedMenuItem::undo(app, Some(ml.undo))?,
            &PredefinedMenuItem::redo(app, Some(ml.redo))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some(ml.cut))?,
            &PredefinedMenuItem::copy(app, Some(ml.copy))?,
            &PredefinedMenuItem::paste(app, Some(ml.paste))?,
            &PredefinedMenuItem::select_all(app, Some(ml.select_all))?,
        ],
    )?;

    let sidebar_i = MenuItem::with_id(
        app,
        "toggle-sidebar",
        m.toggle_sidebar,
        true,
        Some("CmdOrCtrl+\\"),
    )?;
    let theme_i = MenuItem::with_id(app, "toggle-theme", m.toggle_theme, true, None::<&str>)?;
    let find_i = MenuItem::with_id(app, "find", m.find, true, Some("CmdOrCtrl+F"))?;
    let view_menu = Submenu::with_items(
        app,
        m.view,
        true,
        &[&sidebar_i, &theme_i, &find_i],
    )?;

    let window_menu = Submenu::with_items(
        app,
        m.window,
        true,
        &[
            #[cfg(target_os = "windows")]
            &MenuItem::with_id(app, "win-minimize", ml.minimize, true, None::<&str>)?,
            #[cfg(not(target_os = "windows"))]
            &PredefinedMenuItem::minimize(app, Some(ml.minimize))?,
            &PredefinedMenuItem::separator(app)?,
            // macOS 原生全屏有效；Windows 上 muda 的 fullscreen 落进 `_ => {}` 点了
            // 无反应，改用自定义 win-fullscreen 项，由 on_menu_event 调 set_fullscreen。
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::fullscreen(app, Some(ml.fullscreen))?,
            #[cfg(target_os = "windows")]
            &MenuItem::with_id(app, "win-fullscreen", fullscreen_label(lang), true, None::<&str>)?,
        ],
    )?;

    let site_i = MenuItem::with_id(app, "website", m.website, true, None::<&str>)?;
    let mail_i = MenuItem::with_id(app, "feedback", m.feedback, true, None::<&str>)?;
    // 购买页面上写着"打开应用 → License → 输入激活码"，所以应用里必须真有一个能到
    // 那儿的入口（授权胶囊在已激活/商店版下会隐藏，帮助菜单是常驻入口）。
    let license_i = MenuItem::with_id(app, "license", m.license, true, None::<&str>)?;
    // 检查更新：只 emit "check-updates"，联网由前端 services/updates.ts 做 ——
    // 应用启动时不检查，只有用户点这里或右下角的版本号才发那一次请求。
    let update_i = MenuItem::with_id(app, "check-updates", m.check_updates, true, None::<&str>)?;
    /* 商店渠道不出 Help 菜单，与 Pic2WebP / OCR 同形（两仓已过商店审核）：
       「检查更新」是应用外更新入口（Apple 2.4.5(vii) / 微软 10.8.2、10.8.4），
       「官方网站」会把用户引向应用外购买（Apple 3.1.1），「授权」是自研付费墙入口
       （enforced() 在 store 渠道已恒 false，入口一并撤掉）。准则 §18.6 第 6 条与
       §19 第 4 条要求这几项都不出现 —— 只把 enforced() 置 false 不够。

       2026-11-20 收紧：此前 MD 是唯一在商店版保留「官方网站 + 反馈」的仓，理由是
       Help 菜单是应用内唯一反馈入口。这与准则字面冲突，也和已过审的 Pic2WebP / OCR
       不同形；商店版的支持入口改由 listing 的 Support URL 承担。
       直发轨保持原样。运行时未抓包验证，只做静态可达性判定（D-131）。 */
    let diag_i = MenuItem::with_id(
        app,
        "export-diagnostics",
        rocktier_core::diagnostics::menu_label(lang),
        true,
        None::<&str>,
    )?;
    let help_menu = if crate::license::channel() == "direct" {
        Some(Submenu::with_items(app, m.help, true, &[&update_i, &license_i, &site_i, &mail_i, &diag_i])?)
    } else {
        None
    };

    let menu = match help_menu.as_ref() {
        Some(help) => Menu::with_items(
            app,
            &[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu, help],
        )?,
        None => Menu::with_items(
            app,
            &[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu],
        )?,
    };
    app.set_menu(menu)?;
    rocktier_core::window_outer_state!(app);
    Ok(())
}

/// Menu labels for one language.
///
/// Same approach as PDF's, CAD's and Sign's menus: a struct per language
/// instead of widening the old `l(zh, en)` closure to eight arguments — with
/// eight positional string arguments, swapping `ja` and `ko` compiles cleanly
/// and silently shows the wrong language. One field per call site makes that a
/// compile error.
///
/// Unknown codes fall back to English rather than panicking, so a stale
/// `localStorage` value degrades to a usable menu.
///
/// 文案里的字面 `&` 必须写成 `&&`：muda 在 macOS 侧走 `strip_mnemonic`，单个
/// `&` 会被直接删掉（"Find & Replace" 显示成 "Find  Replace"）；Windows 侧
/// Win32 把 `&` 之后那个字母当加速键吞掉，还会给菜单塞一个 Alt+字母。`&&`
/// 两个平台都还原成一个真 `&`。
struct MenuStrings {
    new: &'static str,
    open: &'static str,
    save: &'static str,
    save_as: &'static str,
    export_pdf: &'static str,
    export_html: &'static str,
    file: &'static str,
    edit: &'static str,
    find: &'static str,
    view: &'static str,
    toggle_sidebar: &'static str,
    toggle_theme: &'static str,
    window: &'static str,
    help: &'static str,
    website: &'static str,
    feedback: &'static str,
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
                new: "新建", open: "打开…", save: "保存", save_as: "另存为…",
                export_pdf: "导出 PDF…",
                export_html: "导出单文件 HTML…", file: "文件", edit: "编辑",
                find: "查找替换", view: "显示", toggle_sidebar: "切换侧栏",
                toggle_theme: "切换日夜模式", window: "窗口", help: "帮助",
                website: "官方网站", feedback: "反馈",
                about: "关于 Rocktier Markdown", check_updates: "检查更新…", license: "许可与激活…", quit: "退出",
            },
            "ja" => Self {
                new: "新規", open: "開く…", save: "保存", save_as: "名前を付けて保存…",
                export_pdf: "PDF を書き出し…",
                export_html: "単一ファイル HTML を書き出し…", file: "ファイル", edit: "編集",
                find: "検索・置換", view: "表示", toggle_sidebar: "サイドバーの切り替え",
                toggle_theme: "テーマを切り替え", window: "ウインドウ", help: "ヘルプ",
                website: "公式サイト", feedback: "フィードバック",
                about: "Rocktier Markdown について", check_updates: "アップデートを確認…", license: "ライセンス…", quit: "終了",
            },
            "ko" => Self {
                new: "새로 만들기", open: "열기…", save: "저장", save_as: "다른 이름으로 저장…",
                export_pdf: "PDF 내보내기…",
                export_html: "단일 파일 HTML 내보내기…", file: "파일", edit: "편집",
                find: "찾기 및 바꾸기", view: "보기", toggle_sidebar: "사이드바 전환",
                toggle_theme: "테마 전환", window: "창", help: "도움말",
                website: "공식 웹사이트", feedback: "피드백",
                about: "Rocktier Markdown 정보", check_updates: "업데이트 확인…", license: "라이선스…", quit: "종료",
            },
            "de" => Self {
                new: "Neu", open: "Öffnen…", save: "Speichern", save_as: "Speichern unter…",
                export_pdf: "Als PDF exportieren…",
                export_html: "Als eigenständige HTML exportieren…", file: "Datei", edit: "Bearbeiten",
                find: "Suchen && Ersetzen", view: "Ansicht", toggle_sidebar: "Seitenleiste umschalten",
                toggle_theme: "Design wechseln", window: "Fenster", help: "Hilfe",
                website: "Website", feedback: "Feedback",
                about: "Über Rocktier Markdown", check_updates: "Nach Updates suchen…", license: "Lizenz…", quit: "Beenden",
            },
            "es" => Self {
                new: "Nuevo", open: "Abrir…", save: "Guardar", save_as: "Guardar como…",
                export_pdf: "Exportar a PDF…",
                export_html: "Exportar HTML independiente…", file: "Archivo", edit: "Editar",
                find: "Buscar y reemplazar", view: "Ver", toggle_sidebar: "Alternar barra lateral",
                toggle_theme: "Cambiar tema", window: "Ventana", help: "Ayuda",
                website: "Sitio web", feedback: "Comentarios",
                about: "Acerca de Rocktier Markdown", check_updates: "Buscar actualizaciones…", license: "Licencia…", quit: "Salir",
            },
            "pt" => Self {
                new: "Novo", open: "Abrir…", save: "Salvar", save_as: "Salvar como…",
                export_pdf: "Exportar para PDF…",
                export_html: "Exportar HTML autónomo…", file: "Arquivo", edit: "Editar",
                find: "Localizar e substituir", view: "Exibir", toggle_sidebar: "Alternar barra lateral",
                toggle_theme: "Alternar tema", window: "Janela", help: "Ajuda",
                website: "Site", feedback: "Comentários",
                about: "Sobre o Rocktier Markdown", check_updates: "Verificar atualizações…", license: "Licença…", quit: "Sair",
            },
            "ar" => Self {
                new: "جديد", open: "فتح…", save: "حفظ", save_as: "حفظ باسم…",
                export_pdf: "تصدير PDF…",
                export_html: "تصدير HTML مستقل…", file: "ملف", edit: "تحرير",
                find: "بحث واستبدال", view: "عرض", toggle_sidebar: "تبديل الشريط الجانبي",
                toggle_theme: "تبديل المظهر", window: "نافذة", help: "مساعدة",
                website: "الموقع", feedback: "ملاحظات",
                about: "حول Rocktier Markdown", check_updates: "التحقق من التحديثات…", license: "الترخيص…", quit: "إنهاء",
            },
            // English is both the family default and the fallback.
            _ => Self {
                new: "New", open: "Open…", save: "Save", save_as: "Save As…",
                export_pdf: "Export PDF…",
                export_html: "Export Standalone HTML…", file: "File", edit: "Edit",
                find: "Find && Replace", view: "View", toggle_sidebar: "Toggle Sidebar",
                toggle_theme: "Toggle Theme", window: "Window", help: "Help",
                website: "Website", feedback: "Feedback",
                about: "About Rocktier Markdown", check_updates: "Check for Updates…", license: "License…", quit: "Quit",
            },
        }
    }
}

/// 前端挂载后（以及语言切换时）调用，按 UI 语言构建菜单。
#[tauri::command]
fn build_menu(app: tauri::AppHandle, lang: String) -> Result<(), String> {
    build_app_menu(&app, &lang).map_err(|e| e.to_string())
}

/// 帮助菜单里的外链（官网 / 反馈邮箱），白名单防止任意 URL。
#[tauri::command]
fn open_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    const ALLOWED: [&str; 4] = [
        "https://rocktier.com/",
        "https://www.rocktier.com/",
        // Update dialog → family Releases page. Scoped to our own org.
        "https://github.com/Rocktier/",
        "mailto:",
    ];
    if !ALLOWED.iter().any(|p| url.starts_with(p)) {
        return Err(format!("blocked url: {url}"));
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// 把粘贴的图片写到文档同目录 assets/ 下（前端传 base64）。
/// 相比把几 MB 的 data URL 内联进 .md：文件可移植、体积小一个数量级，
/// 且避免之后每次按键都要让解析管线完整处理那段 base64（本轮 U2）。
#[tauri::command]
#[cfg(desktop)]
fn save_paste_image(path: String, data: String) -> Result<(), String> {
    // 图片落盘同样产出新文件：受授权闸门保护（FAMILY-LICENSE.md §2）。
    // 被拦时前端回退为内联 base64（不写盘），并弹出许可对话框。
    ensure_write_allowed()?;
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| e.to_string())?;
    with_scoped(std::path::Path::new(&path), || -> Result<(), String> {
        if let Some(parent) = std::path::Path::new(&path).parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&path, bytes).map_err(|e| e.to_string())
    })
}

#[tauri::command]
fn record_client_error(code: String, detail: String) {
    rocktier_core::diagnostics::record_client_error(&code, &detail);
}

#[tauri::command]
fn request_app_review() -> bool {
    if crate::license::channel() != "mas" {
        return false;
    }
    rocktier_storekit::request_review()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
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
                let _ = app.emit("open-file", path);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            app.manage(Ready(AtomicBool::new(false)));
            app.manage(CloseWatch {
                requested: AtomicU64::new(0),
                acked: AtomicU64::new(0),
            });
            // 双击关联文件启动时（Windows/Linux）路径在 argv 里，先缓冲起来。
            app.manage(InitialFile(Mutex::new(file_from_args())));
            // 授权状态的落盘目录。取不到就留空，current_license() 会按"不拦截"处理
            // —— 宁可少拦一次，也不能因为一个目录取不到把用户锁在外面（与 PDF 范本同款）。
            if let Ok(dir) = app.path().app_data_dir() {
                rocktier_core::diagnostics::install_panic_hook(dir.clone());
                init_license_dir(dir);
            }
            // MAS：在窗口出现前同步预热内购授权缓存（几十毫秒；非 mas 构建是空操作），
            // 保证第一次 license_status 与写命令拿到的是真实授权态。
            crate::license::warm_mas_cache();
            init_app_handle(app.handle().clone());
            // tao#1235：把冷启动队列里的文档搬进托管状态（setup 晚于
            // application:openURLs:，此刻托管状态与窗口才真正可用）。
            let queued: Vec<String> = PENDING_DOCS
                .lock()
                .expect("PENDING_DOCS poisoned")
                .drain(..)
                .collect();
            if let Some(first) = queued.first() {
                if let Some(state) = app.try_state::<InitialFile>() {
                    if let Ok(mut slot) = state.0.lock() {
                        *slot = Some(first.clone());
                    }
                }
            }
            Ok(())
        })
        // 冷启动竞态补发：Opened 事件可能落在「前端查询 initial_file 之后、
        // 监听器挂载之前」的空窗里（实测复现）。页面加载完成时若仍有待开文档，
        // 再补发一次 —— 前端对同一文档有去重，不会弹两次。
        .on_page_load(|window, payload| {
            if !matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                return;
            }
            if let Some(state) = window.app_handle().try_state::<InitialFile>() {
                if let Ok(slot) = state.0.lock() {
                    if let Some(path) = slot.as_ref() {
                        let _ = window.emit("open-file", path.clone());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            record_client_error,
            request_app_review,
            force_close,
            print_doc,
            mark_ready,
            close_ack,
            open_url,
            git_branch,
            save_recovery,
            save_document,
            read_document,
            path_exists,
            bookmark_create,
            bookmark_resolve,
            list_recovery,
            clear_recovery,
            initial_file,
            save_paste_image,
            license_status,
            report_machine_fingerprint,
            store_receipt,
            clear_receipt,
            mas_purchase,
            mas_restore,
            build_menu,
            share::share_items
        ])
        .on_menu_event(|app, event| {
            if event.id().0.as_str() == "export-diagnostics" {
                rocktier_core::export_diagnostics!(app, "Rocktier Markdown");
                return;
            }
            // ⌘Q / 应用菜单「退出」不能用 PredefinedMenuItem::quit：它直接 app.exit()，
            // 绕过窗口关闭那条未保存守卫（CloseRequested → 前端 confirmDiscard → force_close）。
            // 改为关闭主窗口，复用同一条已被验证的通道；前端未就绪/已崩溃时，
            // on_window_event 里 !ready 会放行默认关闭，窗口销毁后底层触发 ExitRequested
            // 正常退出——不会变成关不掉。取不到窗口时用 app.exit 兜底，保证 ⌘Q 不是死键。
            if event.id().0.as_str() == "quit" {
                match app.get_webview_window("main") {
                    Some(window) => {
                        let _ = window.close();
                    }
                    None => app.exit(0),
                }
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
            // 其余菜单项 → 前端：复用现有的动作处理链（未保存守卫、toast 等都在前端）
            let _ = app.emit("menu-action", event.id().0.as_str());
        })
        .on_window_event(|window, event| {
            // Hand the close decision to the frontend, which checks for
            // unsaved changes before destroying the window.
            if let WindowEvent::CloseRequested { api, .. } = event {
                let ready = window
                    .try_state::<Ready>()
                    .map(|r| r.0.load(Ordering::Acquire))
                    .unwrap_or(false);
                if !ready {
                    return; // 前端未就绪：走默认关闭，避免"僵尸窗口"
                }
                let Some(watch) = window.try_state::<CloseWatch>() else {
                    let _ = window.emit("app-close-requested", ());
                    api.prevent_close();
                    return;
                };
                let gen = watch.requested.fetch_add(1, Ordering::AcqRel) + 1;
                let _ = window.emit("app-close-requested", ());
                api.prevent_close();
                // 看门狗（复审 F5）：emit 后启动 10s 定时器。
                //  - 前端存活 → 立即 close_ack（acked >= gen）→ 不强杀，
                //    用户可以从容处理确认弹窗；
                //  - JS 崩溃 / 事件循环卡死 → 无 ack → 10s 后强制销毁，
                //    "理论上关不掉"变成"最多卡 10 秒"。
                //  - 期间若产生新一轮关窗请求（requested != gen），本轮退避，
                //    由新一轮看门狗接管。
                let w = window.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(10));
                    let Some(watch) = w.try_state::<CloseWatch>() else {
                        return;
                    };
                    if watch.acked.load(Ordering::Acquire) < gen
                        && watch.requested.load(Ordering::Acquire) == gen
                    {
                        let _ = w.destroy();
                    }
                });
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_app_handle, _event| {
        // macOS / iOS 的文件关联不是命令行参数，而是一个事件（Windows 见 file_from_args）。
        // 两种时序都要兜住：冷启动时事件可能早于前端挂载 —— 所以写进 InitialFile，
        // 前端挂载后经 initial_file 拉取；也可能晚于挂载 —— 所以同时 emit 出去。
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = _event {
            for url in urls {
                let Ok(path) = url.to_file_path() else { continue };
                let Some(path) = path.to_str() else { continue };
                if !is_markdown_path(std::path::Path::new(path)) {
                    continue;
                }
                // tao#1235：冷启动时该事件在 setup/托管状态存在之前直达（urls 空、
                // try_state 为 None 都可能发生），所以先入进程级队列，setup 再搬运。
                // 热启动先排空队列：队列只在 setup 里 drain 一次，不排则每打开
                // 一个文件就多残留一条（缓慢内存泄漏）。
                if let Ok(mut q) = PENDING_DOCS.lock() {
                    q.clear();
                    q.push(path.to_string());
                }
                // 热启动（应用已运行）：托管状态与前端监听都在，立即送达。
                if let Some(state) = _app_handle.try_state::<InitialFile>() {
                    if let Ok(mut slot) = state.0.lock() {
                        *slot = Some(path.to_string());
                    }
                }
                let _ = _app_handle.emit("open-file", path);
                break;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(prefix: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "{}-{}-{}",
            prefix,
            std::process::id(),
            TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /* 沙盒下「同目录建 .tmp」被拒时，保存必须还能落地 —— 这是 1.0.26 被
       Apple 拒掉的那条路（2.1(a)：Save failed: unable to write file）。 */
    #[test]
    fn a_denied_temp_file_falls_back_to_writing_the_target() {
        let dir = scratch("md-save-fallback");
        let target = dir.join("doc.md");
        std::fs::write(&target, "old").unwrap();

        let r = write_with_fallback(&target, "new", |_, _| {
            Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "sandbox denied .tmp",
            ))
        });

        assert!(r.is_ok(), "{r:?}");
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "new");
        std::fs::remove_dir_all(&dir).ok();
    }

    /* 不是权限问题就不该退回直接写：磁盘满、路径不存在时盲写会把原文件毁掉。 */
    #[test]
    fn other_errors_are_reported_and_the_original_is_untouched() {
        let dir = scratch("md-save-abort");
        let target = dir.join("doc.md");
        std::fs::write(&target, "old").unwrap();

        let r = write_with_fallback(&target, "new", |_, _| {
            Err(std::io::Error::other("disk full"))
        });

        assert!(r.is_err(), "非权限错误不该被吞掉");
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "old");
        std::fs::remove_dir_all(&dir).ok();
    }

    /* 原子写在可写目录里必须真的换掉内容，且不留临时文件。 */
    #[test]
    fn atomic_write_replaces_the_file_without_leaving_temp_files() {
        let dir = scratch("md-save-atomic");
        let target = dir.join("doc.md");
        std::fs::write(&target, "old").unwrap();

        write_atomic(&target, "new").unwrap();

        assert_eq!(std::fs::read_to_string(&target).unwrap(), "new");
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "残留临时文件：{leftovers:?}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn short_hash_is_stable_and_distinguishes_paths() {
        assert_eq!(short_hash("/a/b.md"), short_hash("/a/b.md"));
        assert_ne!(short_hash("/a/b.md"), short_hash("/a/c.md"));
        assert_eq!(short_hash("x").len(), 8);
    }

    // All drafts live in one flat directory, so the file name must be safe for
    // the filesystem: a raw Windows path would otherwise try to create
    // subdirectories (and a drive-letter colon is outright invalid there).
    #[test]
    fn recovery_file_name_is_filesystem_safe() {
        let n = recovery_file_name("C:\\Users\\me\\My Docs\\notes.md");
        assert!(!n.contains('/'), "{n}");
        assert!(!n.contains('\\'), "{n}");
        assert!(!n.contains(':'), "{n}");
        assert!(n.ends_with(".json"), "{n}");
    }

    // Two documents with the same base name in different folders must not share
    // a draft — the hash is what keeps them apart.
    #[test]
    fn recovery_file_name_is_unique_per_directory() {
        assert_ne!(
            recovery_file_name("/work/a/notes.md"),
            recovery_file_name("/work/b/notes.md")
        );
    }

    #[test]
    fn recovery_file_name_survives_non_ascii_paths() {
        let n = recovery_file_name("/Users/me/笔记/草稿.md");
        assert!(n.ends_with(".json"), "{n}");
        assert!(n.contains("草稿.md"), "{n}");
    }

    /// 验收（FAMILY-LICENSE.md §6 / B-P2 模板验证）：把试用起始时间改到过期后，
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

        let dir = std::env::temp_dir().join(format!("rt-md-license-gate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // LIC_DIR 是进程级单例：本测试是唯一设置它的测试。若将来有人加第二条，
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

/// 书签的真实往返：建一份、解回来，路径必须一致。
///
/// 为什么要跑真 API 而不是只测 base64：这段代码的风险全在 objc2 的调用约定上
/// （feature 没开方法就不生成、指针约定错会崩），纯字符串往返一条都测不出来。
#[cfg(all(test, target_os = "macos"))]
mod bookmark_tests {
    use super::*;

    #[test]
    fn bookmark_round_trip_returns_the_same_file() {
        let dir = std::env::temp_dir().join("rocktier-md-bookmark-roundtrip.md");
        std::fs::write(&dir, "# round trip\n").unwrap();
        let path = dir.to_string_lossy().to_string();

        let token = bookmark_create(path.clone()).expect("应能为已存在的文件生成书签");
        assert!(!token.is_empty(), "书签不能是空串");

        let back = bookmark_resolve(token).expect("刚生成的书签必须解得回来");
        let a = std::fs::canonicalize(&back).expect("解出的路径应存在");
        let b = std::fs::canonicalize(&path).expect("原路径应存在");
        assert_eq!(a, b, "书签解出的路径与原路径不一致：{back} vs {path}");

        let _ = std::fs::remove_file(&dir);
    }

    #[test]
    fn garbage_bookmark_is_rejected_instead_of_panicking() {
        assert!(bookmark_resolve("not-base64!!".to_string()).is_err());
        assert!(bookmark_resolve(String::new()).is_err());
    }
}
