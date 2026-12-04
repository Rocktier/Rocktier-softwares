pub mod crypto;
/// 家族内唯一的产品标识，用作试用记录的副存储命名空间。
///
/// 必须与 `tauri.conf.json` 的 `bundle.identifier` 逐字一致 ——
/// 副存储按它分文件，改了会导致老用户的试用记录读不到（等于白送 7 天）。
/// 改动时两处必须同步。
pub const APP_KEY: &str = "Rocktier.RocktierJournal";

pub mod license;

// 试用地基与机器指纹来自家族共享 crate（2026-12-04）：原先 8 款各抄一份 520 行，
// 改一处漏七处。re-export 成同名模块，`crate::trial::xxx` 的调用点一行不动。
pub use rocktier_core::trial;
// 系统共享菜单（macOS）：逻辑在 `crates/rocktier-core`，8 款共用一份 ——
// **Journal 前端暂不接**：库里每一篇都是密文，共享密文对方打不开，而为了
// 「共享」写一份明文到临时目录，等于把日记最私密的内容落在磁盘上无人清理。
// 命令留着是为了将来做「导出纯文本副本 → 共享」时能直接复用。
// 「投递主线程 + 回传结果 + 平台分叉」这三十行若各写一遍就是 8 个漂移点。
// 包一层模块不是洁癖：`#[macro_export]` 会把 tauri 生成的 `__cmd__share_items`
// 提到 crate root，命令定义在 root 就与它撞名（E0255）。
pub mod share {
    rocktier_core::share_sheet_command!(share_items);
}

pub mod license_gate;
pub mod menu;
pub mod vault;
