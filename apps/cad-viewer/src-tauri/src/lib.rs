pub mod aci;
pub mod commands;
pub mod drawing;
pub mod dxf_ascii;
// 授权：试用状态与回执验签（单一来源 docs/rocktier/license.rs，规程 FAMILY-LICENSE.md）。
// 写命令的拦截在 commands.rs 的 ensure_write_allowed，界面在 LicenseDialog.svelte。
/// 家族内唯一的产品标识，用作试用记录的副存储命名空间。
///
/// 必须与 `tauri.conf.json` 的 `bundle.identifier` 逐字一致 ——
/// 副存储按它分文件，改了会导致老用户的试用记录读不到（等于白送 7 天）。
/// 改动时两处必须同步。
pub const APP_KEY: &str = "Rocktier.RocktierCADViewer";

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

pub mod menu;
pub mod model;
pub mod pdf;

use std::sync::Mutex;

use tauri::{Emitter, Manager};

/// Paths the OS asked us to open, buffered until the webview is ready — on a
/// cold start the open event arrives before the frontend exists.
#[derive(Default)]
struct OpenedFiles(Mutex<Vec<String>>);

/// 启动期到达的图纸队列（tao#1235：macOS 冷启动"打开方式"的
/// application:openURLs: 早于 setup/托管状态直达回调，`try_state` 那时
/// 拿不到任何东西——必须在进程级静态里排队，setup 后再搬进托管状态。
/// Chromium 的 `_startupComplete` 同款思路）。
static PENDING_OPEN: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn looks_like_drawing(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    !path.starts_with('-') && (lower.ends_with(".dxf") || lower.ends_with(".dwg"))
}

/// 从命令行参数提取待打开的图纸路径（Windows/Linux 冷启动走 argv，
/// `single_instance` 仅在二次拉起时触发，首次启动必须自读）。
fn collect_arg_drawings<I>(args: I) -> Vec<String>
where
    I: IntoIterator<Item = std::ffi::OsString>,
{
    args.into_iter()
        .filter_map(|a| a.into_string().ok())
        .filter(|p| looks_like_drawing(p))
        .collect()
}

fn push_opened_files(app: &tauri::AppHandle, paths: Vec<String>) {
    let paths: Vec<String> = paths
        .into_iter()
        .filter(|p| looks_like_drawing(p))
        .collect();
    if paths.is_empty() {
        return;
    }
    // 冷启动：托管状态尚不存在，只能进进程级队列，setup 后搬运。
    // 热启动时先把队列排空：队列只在 setup 里 drain 一次，不排则每打开
    // 一个图纸就多残留一条（缓慢内存泄漏）。
    if let Ok(mut pending) = PENDING_OPEN.lock() {
        pending.clear();
        pending.extend(paths.iter().cloned());
    }
    // 热启动：托管状态与前端监听都在，直接入队 + 送达。
    if let Some(state) = app.try_state::<OpenedFiles>() {
        if let Ok(mut queued) = state.0.lock() {
            queued.extend(paths.iter().cloned());
        }
    }
    let _ = app.emit("opened", paths);
}

/// Drains the buffered paths; the frontend calls this once on startup.
/// 前端挂载后（及语言切换时）按 UI 语言重建菜单。
#[tauri::command]
fn build_menu(app: tauri::AppHandle, lang: String) -> Result<(), String> {
    menu::build(&app, &lang).map_err(|e| e.to_string())
}

#[tauri::command]
fn opened_files(state: tauri::State<OpenedFiles>) -> Vec<String> {
    state
        .0
        .lock()
        .map(|mut queued| std::mem::take(&mut *queued))
        .unwrap_or_default()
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
    let builder = tauri::Builder::default()
        .on_menu_event(|app, event| {
            if event.id().0.as_str() == "export-diagnostics" {
                rocktier_core::export_diagnostics!(app, "Rocktier CAD Viewer");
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
        });

    // Registered first: on Windows/Linux the shell opens a file by launching a
    // second process, and this forwards its argv to the running instance, so
    // the frontend only ever sees the `opened` event.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        push_opened_files(app, argv.into_iter().skip(1).collect());
    }));

    builder
        .plugin(tauri_plugin_dialog::init())
        // 2026-11-25：窗口尺寸/位置记忆（8 款此前全缺，HIG 清单一条）。
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .manage(OpenedFiles::default())
        .setup(|app| {
            // MAS 渠道预热 StoreKit 授权缓存（其余渠道自行跳过）。
            crate::license::warm_mas_cache();
            // tao#1235：把冷启动队列里的图纸搬进托管状态（此刻窗口与
            // 前端尚未就绪，前端挂载后会通过 opened_files 命令拉走）。
            let mut queued: Vec<String> = PENDING_OPEN
                .lock()
                .expect("PENDING_OPEN poisoned")
                .drain(..)
                .collect();
            for p in collect_arg_drawings(std::env::args_os().skip(1)) {
                if !queued.contains(&p) {
                    queued.push(p);
                }
            }
            if let Some(state) = app.try_state::<OpenedFiles>() {
                if let Ok(mut slot) = state.0.lock() {
                    slot.extend(queued);
                }
            }
            // 授权状态的落盘目录。取不到就留空，current_license() 会按"不拦截"处理
            // —— 宁可少拦一次，也不能因为一个目录取不到把用户锁在外面（与 PDF 范本同款）。
            if let Ok(dir) = app.path().app_data_dir() {
                rocktier_core::diagnostics::install_panic_hook(dir.clone());
                commands::init_license_dir(dir);
            }
            commands::init_app_handle(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            record_client_error,
            request_app_review,
            sample_drawing,
            commands::open_drawing,
            commands::open_url,
            commands::save_export,
            commands::license_status,
            commands::mas_purchase,
            commands::mas_restore,
            commands::report_machine_fingerprint,
            commands::store_receipt,
            commands::clear_receipt,
            build_menu,
            opened_files,
            share::share_items
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // macOS/iOS hand opened files over as an event rather than argv.
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            if let tauri::RunEvent::Opened { urls } = event {
                let paths = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                push_opened_files(app, paths);
            }

            #[cfg(not(any(target_os = "macos", target_os = "ios")))]
            {
                let _ = (app, event);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::collect_arg_drawings;
    use std::ffi::OsString;

    #[test]
    fn collects_multiple_drawings_and_skips_flags() {
        let args = [
            "--disable-gpu",
            "a.dwg",
            "-flag.dxf",
            "B.DXF",
            "readme.txt",
            "c.Dwg",
        ]
        .into_iter()
        .map(OsString::from);
        assert_eq!(collect_arg_drawings(args), vec!["a.dwg", "B.DXF", "c.Dwg"]);
    }
}


/// 空态「Try a sample」：把内置示例 DXF 写到缓存目录并返回路径。
#[tauri::command]
fn sample_drawing(app: tauri::AppHandle) -> Result<String, String> {
    use tauri::Manager as _;
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("sample-fan.dxf");
    std::fs::write(&path, include_bytes!("../../fixtures/01_fan.dxf"))
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}
