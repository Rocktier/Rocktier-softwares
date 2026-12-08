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

