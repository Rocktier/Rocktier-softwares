//! Rocktier 家族共享的 Rust 侧逻辑。
//!
//! 存在的理由（2026-12-04，家族优化计划 §一.2）：8 款 app 各自复制了一份
//! `trial.rs`（520 行、逐字相同，只有 Pic2WebP 一处 `if let` 链式语法不同），
//! 任何一处修复都要改 8 遍，漏一处就漂移。抽成 crate 后编译期只有一份。
//!
//! 放进来的门槛：**不依赖 tauri、不依赖任何 app 的模块**，纯 std。
//! `license.rs` 不行 —— 它用的是 ed25519 + keyring，各款 feature 组合不同；
//! `menu.rs` 不行 —— 菜单项与产品功能绑定，本来就该各写各的。
//!
//! 用法（各 app 根文件）：
//! ```ignore
//! pub use rocktier_core::trial;
//! ```
//! 这样 `crate::trial::xxx` 的既有调用点一行都不用改。

pub mod menu_labels;
pub mod trial;

/// 平台习惯差异的快捷键。
pub mod shortcuts {
    /// 退出菜单的加速键。macOS 保留 ⌘Q；Windows 交给系统的 Alt+F4，
    /// 不再挂一个非习惯的 Ctrl+Q。
    pub fn quit_accelerator(is_windows: bool) -> Option<&'static str> {
        if is_windows {
            None
        } else {
            Some("CmdOrCtrl+Q")
        }
    }

    #[cfg(test)]
    mod tests {
        use super::quit_accelerator;

        #[test]
        fn mac_keeps_cmd_q() {
            assert_eq!(quit_accelerator(false), Some("CmdOrCtrl+Q"));
        }

        #[test]
        fn windows_leaves_quit_to_the_system() {
            assert_eq!(quit_accelerator(true), None);
        }
    }
}

/// Windows 窗口尺寸校正（阶段 346 P2-2）。
///
/// `tauri-plugin-window-state` 记的是 **inner size**，Windows 原生菜单条又占掉
/// 客户区一条高度，于是「最后一次手动调好的窗口」与下一次启动之间会出现
/// 固定 20px 的偏差。这里改按 **outer size** 校正：启动建好菜单后，把 inner
/// 尺寸补上 outer 的差值，两次启动的外框尺寸就对齐了。
pub mod window_outer {
    /// 返回 inner size 需要补的 `(dw, dh)`；无需校正时返回 `None`。
    /// 差值超过 240px 视为换屏/缩放导致，不硬套。
    pub fn restore_delta(saved_w: u32, saved_h: u32, outer_w: u32, outer_h: u32) -> Option<(i64, i64)> {
        if saved_w == 0 || saved_h == 0 {
            return None;
        }
        let dw = saved_w as i64 - outer_w as i64;
        let dh = saved_h as i64 - outer_h as i64;
        if dw == 0 && dh == 0 {
            return None;
        }
        if dw.abs() > 240 || dh.abs() > 240 {
            return None;
        }
        Some((dw, dh))
    }

    #[cfg(test)]
    mod tests {
        use super::restore_delta;

        #[test]
        fn same_size_needs_no_correction() {
            assert_eq!(restore_delta(1200, 800, 1200, 800), None);
        }

        #[test]
        fn menu_height_is_added_back() {
            assert_eq!(restore_delta(1200, 820, 1200, 800), Some((0, 20)));
        }

        #[test]
        fn monitor_change_is_ignored() {
            assert_eq!(restore_delta(1920, 1080, 1200, 800), None);
        }

        #[test]
        fn missing_state_is_ignored() {
            assert_eq!(restore_delta(0, 0, 1200, 800), None);
        }
    }
}

/// 统一诊断报告（阶段 346 · 子包一）。
///
/// 只采集环境事实：应用名/版本、操作系统与版本、架构、Tauri 版本、
/// WebView 引擎版本。**不读任何用户文件、不读许可证、不含正文与私钥**。
/// 8 款共用同一份渲染逻辑，避免各写一份后漂移。
pub mod diagnostics {
    use std::fmt::Write as _;
    use std::path::{Path, PathBuf};
    use std::sync::{Once, OnceLock};

    const LAST_CRASH_FILE: &str = "last-crash.txt";
    static CRASH_DIR: OnceLock<PathBuf> = OnceLock::new();
    static PANIC_HOOK: Once = Once::new();

    /// 帮助菜单里的「导出诊断报告…」文案，随界面语言走。
    pub fn menu_label(lang: &str) -> &'static str {
        match lang.split(['-', '_']).next().unwrap_or("") {
            "zh" => "导出诊断报告…",
            "ja" => "診断情報を書き出す…",
            "ko" => "진단 정보 내보내기…",
            "fr" => "Exporter le diagnostic…",
            "de" => "Diagnosebericht exportieren…",
            "es" => "Exportar diagnóstico…",
            "pt" => "Exportar diagnóstico…",
            "ar" => "تصدير تقرير التشخيص…",
            _ => "Export diagnostics…",
        }
    }

    /// 写出报告并返回文件路径。目录不存在会创建。
    pub fn write_report(
        dir: &Path,
        app_name: &str,
        app_version: &str,
        tauri_version: &str,
    ) -> std::io::Result<PathBuf> {
        std::fs::create_dir_all(dir)?;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let path = dir.join(format!("rocktier-diagnostics-{stamp}.txt"));
        std::fs::write(&path, snapshot(app_name, app_version, tauri_version))?;
        Ok(path)
    }

    /// 最近错误环形缓冲（最多 32 条）。调用方必须只传脱敏后的错误码与短描述，
    /// 禁止传文件名、路径、许可证码或正文。
    static RECENT_ERRORS: std::sync::Mutex<Vec<(String, String, u64)>> =
        std::sync::Mutex::new(Vec::new());

    pub fn record_error(code: &str, detail: &str) {
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let mut detail = detail.chars().take(160).collect::<String>();
        if detail.chars().count() == 160 {
            detail.push('…');
        }
        if let Ok(mut log) = RECENT_ERRORS.lock() {
            log.push((code.to_string(), detail, at));
            if log.len() > 32 {
                let drop = log.len() - 32;
                log.drain(0..drop);
            }
        }
    }

    /// 前端脚本错误入口：只保留 ASCII 错误码与脱敏短描述，去掉路径分隔符与非图形字符。
    pub fn record_client_error(code: &str, detail: &str) {
        let code: String = code
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
            .take(32)
            .collect();
        let detail = sanitize_detail(detail);
        record_error(if code.is_empty() { "CLIENT_ERROR" } else { &code }, &detail);
    }

    fn sanitize_detail(detail: &str) -> String {
        detail
            .replace(['/', '\\'], " ")
            .chars()
            .filter(|c| c.is_ascii_graphic() || *c == ' ')
            .take(120)
            .collect()
    }

    /// 安装 panic hook：只把脱敏后的源码位置与时间戳写入 app_data_dir/last-crash.txt，
    /// 不写 panic payload（其中可能带路径、文件名或授权码）。panic=abort 下 hook 仍会先执行。
    pub fn install_panic_hook(app_data_dir: PathBuf) {
        let _ = CRASH_DIR.set(app_data_dir);
        PANIC_HOOK.call_once(|| {
            let previous = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |info| {
                if let Some(dir) = CRASH_DIR.get() {
                    let at = now_secs();
                    let source = info
                        .location()
                        .map(|l| sanitize_source(l.file(), l.line(), l.column()))
                        .unwrap_or_else(|| "unknown".to_string());
                    write_crash_record(dir, at, &source);
                }
                previous(info);
            }));
        });
    }

    fn now_secs() -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }

    pub(crate) fn sanitize_source(file: &str, line: u32, column: u32) -> String {
        let base = file.rsplit(['/', '\\']).next().unwrap_or("unknown");
        let safe: String = base
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
            .take(80)
            .collect();
        let safe = if safe.is_empty() { "unknown".to_string() } else { safe };
        format!("{safe}:{line}:{column}")
    }

    pub(crate) fn write_crash_record(dir: &Path, at: u64, source: &str) {
        let _ = std::fs::create_dir_all(dir);
        let body = format!("timestamp: {at}\nsource: {source}\nkind: panic\n");
        let _ = std::fs::write(dir.join(LAST_CRASH_FILE), body);
    }

    pub fn recent_errors() -> Vec<(String, String, u64)> {
        RECENT_ERRORS
            .lock()
            .map(|log| log.clone())
            .unwrap_or_default()
    }

    #[cfg(test)]
    pub fn clear_recent_errors() {
        if let Ok(mut log) = RECENT_ERRORS.lock() {
            log.clear();
        }
    }

    /// 报告正文。所有字段都是环境事实；采集失败写 `unknown`，不中断导出。
    pub fn snapshot(app_name: &str, app_version: &str, tauri_version: &str) -> String {
        let mut out = String::new();
        let _ = writeln!(out, "Rocktier diagnostics");
        let _ = writeln!(out, "app: {} {}", app_name, app_version);
        let _ = writeln!(out, "tauri: {}", tauri_version);
        let _ = writeln!(out, "os: {} {}", std::env::consts::OS, os_version());
        let _ = writeln!(out, "arch: {}", std::env::consts::ARCH);
        let _ = writeln!(out, "webview: {}", webview_version());
        let errors = recent_errors();
        let _ = writeln!(out, "recent errors: {}", errors.len());
        for (code, detail, at) in errors.iter().take(8) {
            let _ = writeln!(out, "- [{at}] {code}: {detail}");
        }
        if let Some(dir) = CRASH_DIR.get() {
            if let Ok(raw) = std::fs::read_to_string(dir.join(LAST_CRASH_FILE)) {
                let raw = raw.trim();
                if !raw.is_empty() {
                    let _ = writeln!(out, "last crash:");
                    for line in raw.lines().take(6) {
                        let short: String = line.chars().take(200).collect();
                        let _ = writeln!(out, "- {short}");
                    }
                }
            }
        }
        let _ = writeln!(out);
        let _ = writeln!(out, "No documents, licence codes or device identifiers are included.");
        out
    }

    fn os_version() -> String {
        #[cfg(target_os = "macos")]
        {
            if let Some(v) = plist_value(
                "/System/Library/CoreServices/SystemVersion.plist",
                "ProductVersion",
            ) {
                return v;
            }
        }
        #[cfg(target_os = "windows")]
        {
            // zh-CN 控制台默认 GBK，ver 的「版本」二字会按 GBK 输出、
            // from_utf8_lossy 解出来就是「汾」。先把代码页切到 UTF-8 再取。
            let mut cmd = std::process::Command::new("cmd");
            cmd.args(["/C", "chcp 65001>nul && ver"]);
            crate::no_window(&mut cmd);
            if let Ok(out) = cmd.output() {
                let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !text.is_empty() {
                    return text;
                }
            }
        }
        "unknown".to_string()
    }

    fn webview_version() -> String {
        #[cfg(target_os = "macos")]
        {
            // WebKit 引擎随系统 Safari 更新，取 Safari 的版本作近似值。
            if let Some(v) = plist_value(
                "/Applications/Safari.app/Contents/Info.plist",
                "CFBundleShortVersionString",
            ) {
                return format!("WebKit (Safari {v})");
            }
        }
        #[cfg(target_os = "windows")]
        {
            // WebView2 Evergreen 客户端固定 GUID，`pv` 即浏览器版本。
            const KEY: &str = r"HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
            let mut cmd = std::process::Command::new("reg");
            cmd.args(["query", KEY, "/v", "pv"]);
            crate::no_window(&mut cmd);
            if let Ok(out) = cmd.output() {
                let text = String::from_utf8_lossy(&out.stdout);
                if let Some(v) = text.split_whitespace().find(|t| t.chars().next().is_some_and(|c| c.is_ascii_digit())) {
                    return format!("WebView2 {v}");
                }
            }
        }
        "unknown".to_string()
    }

    #[cfg(target_os = "macos")]
    fn plist_value(path: &str, key: &str) -> Option<String> {
        let text = std::fs::read_to_string(path).ok()?;
        let marker = format!("<key>{key}</key>");
        let after = text.split(&marker).nth(1)?;
        let start = after.find("<string>")? + "<string>".len();
        let rest = &after[start..];
        let end = rest.find("</string>")?;
        Some(rest[..end].trim().to_string())
    }
}

#[cfg(test)]
mod diagnostics_tests {
    use super::diagnostics;

    #[test]
    fn snapshot_has_environment_fields_and_no_local_paths() {
        let text = diagnostics::snapshot("Rocktier PDF", "1.2.3", "2.9.5");
        assert!(text.contains("app: Rocktier PDF 1.2.3"));
        assert!(text.contains("tauri: 2.9.5"));
        assert!(text.contains("os: "));
        assert!(text.contains("arch: "));
        assert!(text.contains("webview: "));
        assert!(!text.contains("/Users/"));
        assert!(!text.contains("License"));
    }

    #[test]
    fn recent_errors_land_in_snapshot_and_are_capped() {
        diagnostics::clear_recent_errors();
        diagnostics::record_error("E_TEST", "desensitised detail");
        let text = diagnostics::snapshot("Rocktier PDF", "1.2.3", "2.9.5");
        assert!(text.contains("recent errors: 1"));
        assert!(text.contains("E_TEST: desensitised detail"));
        for i in 0..40 {
            diagnostics::record_error("E_FILL", &format!("n{i}"));
        }
        assert_eq!(diagnostics::recent_errors().len(), 32);
        diagnostics::clear_recent_errors();
    }

    #[test]
    fn windows_os_version_forces_utf8_codepage() {
        // 静态守护：cmd ver 必须先切 65001，否则中文 Windows 的「版本」会乱码。
        let src = include_str!("lib.rs");
        assert!(src.contains("chcp 65001"));
    }

    #[test]
    fn menu_label_follows_locale() {
        assert_eq!(diagnostics::menu_label("zh-CN"), "导出诊断报告…");
        assert_eq!(diagnostics::menu_label("de"), "Diagnosebericht exportieren…");
        assert_eq!(diagnostics::menu_label("xx"), "Export diagnostics…");
    }

    #[test]
    fn client_error_is_sanitized() {
        diagnostics::clear_recent_errors();
        diagnostics::record_client_error("UI/ERR", "bad /Users/secret/file.txt path");
        let errs = diagnostics::recent_errors();
        assert_eq!(errs.len(), 1);
        assert_eq!(errs[0].0, "UIERR");
        assert!(!errs[0].1.contains("/Users/"));
        assert!(errs[0].1.contains("bad"));
        diagnostics::clear_recent_errors();
    }

    #[test]
    fn panic_location_keeps_only_basename() {
        assert_eq!(diagnostics::sanitize_source("/Users/secret/app.rs", 12, 3), "app.rs:12:3");
        assert_eq!(diagnostics::sanitize_source("C:\\secret\\app.rs", 5, 1), "app.rs:5:1");
        assert_eq!(diagnostics::sanitize_source("", 1, 1), "unknown:1:1");
    }

    #[test]
    fn crash_record_has_no_paths_or_payload() {
        let dir = std::env::temp_dir().join(format!("rt-core-crash-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        diagnostics::write_crash_record(&dir, 123, "app.rs:1:2");
        let raw = std::fs::read_to_string(dir.join("last-crash.txt")).expect("crash record");
        assert!(raw.contains("source: app.rs:1:2"));
        assert!(raw.contains("kind: panic"));
        assert!(!raw.contains('/'));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// 在菜单点击里调用：把环境快照写到下载目录（取不到时退回应用数据目录）。
///
/// 只写文件，不弹保存对话框 —— 避开阻塞式对话框与后台线程的时序坑；
/// 文件名带时间戳，重复导出不会覆盖。
#[macro_export]
macro_rules! export_diagnostics {
    ($app:expr, $name:expr) => {{
        use tauri::Manager as _;
        use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
        let handle = tauri::AppHandle::clone(&$app);
        let version = handle.package_info().version.to_string();
        let dir = handle
            .path()
            .download_dir()
            .map(|d| (d, true))
            .or_else(|_| handle.path().app_data_dir().map(|d| (d, false)));
        let message = match dir {
            Ok((dir, in_downloads)) => match $crate::diagnostics::write_report(&dir, $name, &version, tauri::VERSION) {
                Ok(_) if in_downloads => "Diagnostics saved to Downloads. You can send it to hello@rocktier.com if you want help. It contains no file contents or paths.\n\n诊断报告已保存到「下载」文件夹，可自愿发送至 hello@rocktier.com（不含文件内容与路径）。",
                Ok(_) => "Diagnostics saved to the app data folder. You can send it to hello@rocktier.com if you want help. It contains no file contents or paths.\n\n诊断报告已保存到应用数据文件夹，可自愿发送至 hello@rocktier.com（不含文件内容与路径）。",
                Err(_) => "Could not save the diagnostics report.\n\n诊断报告保存失败。",
            },
            Err(_) => "Could not find a folder to save the diagnostics report.\n\n找不到保存诊断报告的文件夹。",
        };
        let _ = handle
            .dialog()
            .message(message)
            .title("Rocktier Diagnostics")
            .kind(MessageDialogKind::Info)
            .show(|_| {});
    }};
}

/// 在菜单建好之后调用一次：记录 outer size、登记退出前保存，
/// 并按上次的 outer size 校正本次启动的 inner 尺寸。
///
/// 非 Windows 平台展开为空操作 —— 主窗口尺寸在 macOS 上由插件直接复原，
/// 没有原生菜单占客户区的问题。各款在 `build_app_menu` / `build_menu` 的
/// `set_menu` 之后调用一次即可；内部用 `Once` 防止语言切换重建菜单时重复校正。
#[macro_export]
macro_rules! window_outer_state {
    ($app_handle:expr) => {{
        #[cfg(target_os = "windows")]
        {
            use std::sync::Once;

            fn state_path<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<std::path::PathBuf> {
                use tauri::Manager as _;
                app.path().app_config_dir().ok().map(|d| d.join(".window-outer"))
            }

            fn persist<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
                use tauri::Manager as _;
                let Some(win) = app.get_webview_window("main") else { return; };
                let Ok(outer) = win.outer_size() else { return; };
                let Some(path) = state_path(app) else { return; };
                if let Some(dir) = path.parent() {
                    let _ = std::fs::create_dir_all(dir);
                }
                let _ = std::fs::write(&path, format!("{} {}", outer.width, outer.height));
            }

            fn apply<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
                use tauri::Manager as _;
                let Some(win) = app.get_webview_window("main") else { return; };
                let Some(path) = state_path(app) else { return; };
                let Ok(txt) = std::fs::read_to_string(&path) else { return; };
                let mut it = txt.split_whitespace();
                let (Some(w), Some(h)) = (it.next(), it.next()) else { return; };
                let (Ok(sw), Ok(sh)) = (w.parse::<u32>(), h.parse::<u32>()) else { return; };
                let (Ok(outer), Ok(inner)) = (win.outer_size(), win.inner_size()) else { return; };
                let Some((dw, dh)) = $crate::window_outer::restore_delta(sw, sh, outer.width, outer.height) else {
                    return;
                };
                let nw = (inner.width as i64 + dw).max(320) as u32;
                let nh = (inner.height as i64 + dh).max(240) as u32;
                let _ = win.set_size(tauri::PhysicalSize::new(nw, nh));
            }

            static ONCE: Once = Once::new();
            let handle = tauri::AppHandle::clone(&$app_handle);
            ONCE.call_once(move || {
                use tauri::Manager as _;
                if let Some(win) = handle.get_webview_window("main") {
                    let close_handle = handle.clone();
                    win.on_window_event(move |e| {
                        if matches!(e, tauri::WindowEvent::CloseRequested { .. }) {
                            persist(&close_handle);
                        }
                    });
                }
                apply(&handle);
            });
        }
        let _ = &$app_handle;
    }};
}

/// 为子进程屏蔽 Windows 控制台窗口闪现（`CREATE_NO_WINDOW`）。
///
/// Windows GUI 应用启动控制台子进程（如 `reg`、`git`、外部 CLI 引擎）时，
/// 不加此标志会短暂闪出一个黑色 cmd 窗口。非 Windows 平台为无操作。
pub fn no_window(cmd: &mut std::process::Command) -> &mut std::process::Command {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[cfg(target_os = "macos")]
pub mod macos_share;

/// 非 macOS 平台的同名入口。
///
/// Windows / Linux 没有「系统共享菜单」这个统一概念（各 app 自行注册 intent，
/// 没有可以一次性对齐的等价物），所以如实返回不支持 —— 前端据此把「共享」
/// 入口整块隐藏。假装成功再无声失败，是最难排查的那类 bug。
#[cfg(not(target_os = "macos"))]
pub mod macos_share {
    /// # Safety
    ///
    /// 参数被忽略，传任何值都安全。保留 `unsafe` 只是为了让两边的调用点
    /// 写法一致，不必给调用方加 `cfg`。
    pub unsafe fn share_paths(_window: usize, _paths: &[String]) -> Result<(), String> {
        Err("native share sheet is only available on macOS".into())
    }
}

/// 声明一个「弹出系统共享菜单」的 Tauri 命令，挂到调用方的
/// `invoke_handler!` 里即可。
///
/// 为什么用宏而不是让 8 款各写一遍：这段逻辑每次都是三十行（投递主线程、
/// 回传结果、平台分叉），8 份就是 8 个漂移点，而 `rocktier_core` 本身不能
/// 依赖 tauri。宏展开发生在调用方 crate，那边本来就有 tauri。
///
/// ```ignore
/// rocktier_core::share_sheet_command!(share_items);
/// // ... .invoke_handler(tauri::generate_handler![..., share_items])
/// ```
#[macro_export]
macro_rules! share_sheet_command {
    ($name:ident) => {
        /// 弹出 macOS 系统共享菜单（AirDrop / 邮件 / 信息 / 备忘录 / 第三方）。
        ///
        /// 非 macOS 返回错误串而不是静默成功 —— 前端据此隐藏入口。
        #[tauri::command]
        pub fn $name(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
            #[cfg(target_os = "macos")]
            {
                // AppKit 只允许主线程碰视图，所以「取窗口指针 + 弹菜单」整段
                // 投递到主线程，再用 channel 把结果带回来。少了这一步，前端
                // 拿到的 Ok 只代表「消息已投递」，菜单真崩了它也不知道。
                let win = window.clone();
                let (tx, rx) = std::sync::mpsc::channel();
                tauri::Manager::app_handle(&window)
                    .run_on_main_thread(move || {
                        let outcome = match win.ns_window() {
                            Ok(ptr) => unsafe {
                                $crate::macos_share::share_paths(ptr as usize, &paths)
                            },
                            Err(e) => Err(e.to_string()),
                        };
                        let _ = tx.send(outcome);
                    })
                    .map_err(|e| e.to_string())?;
                // 主线程把菜单弹出来就走完闭包了（`showRelativeToRect:` 同步返回），
                // 正常在毫秒级。两秒是给「主线程正忙」留的余量：超时说明主线程
                // 卡住了，这时返回错误比让命令线程永远挂着强。
                return rx
                    .recv_timeout(std::time::Duration::from_secs(2))
                    .map_err(|_| "sharing timed out".to_string())?;
            }
            // 两个 cfg 块都写 `return`，而不是靠「最后一块当尾部表达式」：
            // cfg 移除发生在类型检查之前，靠尾部推断会让两边的返回类型暗中
            // 挂钩，将来加一个平台分支就报 mismatched types。
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (window, paths);
                return Err("native share sheet is only available on macOS".into());
            }
        }
    };
}

