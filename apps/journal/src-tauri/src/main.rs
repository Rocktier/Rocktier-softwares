#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// 业务模块都编在 lib 目标里（`mod` 声明见 lib.rs），这里直接引用 lib 的导出。
// 重复声明会得到两个不同的 crate::license_gate，`#[tauri::command]` 也会被注册两次。
use rocktier_journal_lib::{license_gate, menu, vault};
use tauri::Manager;

/// 把应用主题同步给 macOS 窗口外观 —— NSVisualEffectView 的材质跟随窗口
/// appearance 的深浅；不跟的话，深色应用挂在浅色系统上时侧栏会透出浅色材质。
#[tauri::command]
fn set_native_window_theme(theme: String, window: tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let theme = if theme == "dark" {
            tauri::Theme::Dark
        } else {
            tauri::Theme::Light
        };
        let _ = window.set_theme(Some(theme));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (theme, window);
}

#[tauri::command]
fn record_client_error(code: String, detail: String) {
    rocktier_core::diagnostics::record_client_error(&code, &detail);
}

#[tauri::command]
fn request_app_review() -> bool {
    if rocktier_journal_lib::license::channel() != "mas" {
        return false;
    }
    rocktier_storekit::request_review()
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        // 2026-11-25：窗口尺寸/位置记忆（8 款此前全缺，HIG 清单一条）。
        .plugin(tauri_plugin_window_state::Builder::default().build())
        // 单实例（2026-12-02）：Windows 上二次启动共用同一个 EBWebView 用户目录，
        // 第二个 WebView2 起不来 —— 窗口停在 160x28、JS 不执行、四种关窗方式全失效。
        // 与 cad-viewer / pic2webp 同款：argv 转交已运行实例并唤到前台。
        // 注意本回调只负责唤前台，不接管 argv 里的文件（各款自己的打开链路不同）。
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        // 菜单事件处理只在这里注册一次（其余七款产品同款写法）。
        // 不能挂进 menu::build_app_menu —— 它每次重建菜单都会被调一次，
        // 而 on_menu_event 是累加监听器：切语言几次，点一下就会触发几次
        // （切换类操作被抵消 = 「点了没反应」）。详见 menu.rs 的注释。
        .on_menu_event(|app, event| menu::handle_menu_event(app, event.id().as_ref()))
        .setup(|app| {
            // 初建用英文；前端挂载后会按持久化语言调 build_menu 重建（MD 同款模式）
            menu::build_app_menu(&app.handle().clone(), "en")?;
            // 删除/覆盖保险箱采用 7 天墓碑制（vault::tombstone_vault_dir），启动时清扫过期墓碑
            vault::cleanup_deleted_vaults(app.handle());
            // L6 家族授权：注入落盘目录与 AppHandle（闸门发事件用）
            if let Ok(dir) = app.path().app_data_dir() {
                rocktier_core::diagnostics::install_panic_hook(dir.clone());
                license_gate::init_license_dir(dir);
            }
            license_gate::init_app_handle(app.handle().clone());
            // MAS 渠道启动时预热 StoreKit 授权缓存（直发/商店渠道内部会自行跳过）。
            rocktier_journal_lib::license::warm_mas_cache();
            // macOS 原生 Sidebar 材质：窗口在 tauri.macos.conf.json 设为透明，
            // 这层 NSVisualEffectView 垫在 WebView 下方，CSS 侧栏半透即透出桌面壁纸。
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial, NSVisualEffectState};
                let _ = apply_vibrancy(
                    &window,
                    NSVisualEffectMaterial::Sidebar,
                    Some(NSVisualEffectState::FollowsWindowActiveState),
                    None,
                );
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            record_client_error,
            request_app_review,
            set_native_window_theme,
            menu::build_menu,
            menu::open_url,
            vault::force_create_vault,
            vault::delete_vault,
            vault::get_hint,
            vault::check_vault_exists,
            vault::init_vault,
            vault::unlock_vault,
            vault::recover_vault,
            vault::regenerate_recovery_code,
            vault::lock_vault,
            vault::save_diary,
            vault::load_diary,
            vault::list_diaries,
            vault::delete_diary,
            vault::search_diaries,
            vault::export_vault,
            vault::restore_vault,
            license_gate::license_status,
            license_gate::mas_purchase,
            license_gate::mas_restore,
            license_gate::report_machine_fingerprint,
            license_gate::store_receipt,
            license_gate::clear_receipt,
            rocktier_journal_lib::share::share_items,
        ])
        .manage(vault::VaultState::new())
        .run(tauri::generate_context!())
        .expect("error while running Rocktier Journal");
}
