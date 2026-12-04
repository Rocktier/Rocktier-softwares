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

pub mod trial;
