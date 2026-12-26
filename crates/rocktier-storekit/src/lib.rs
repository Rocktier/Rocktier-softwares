//! Mac App Store 内购（StoreKit 2）的 Rust 封装。
//!
//! 购买 / 恢复由系统面板完成；本模块把 async 的 StoreKit 调用变成阻塞调用，
//! 只应在 `spawn_blocking` 的线程上使用。Swift shim 只在 MAS 构建
//! （`--features mas` → 本 crate 的 `storekit` feature）里编译并链接；
//! 其余构建返回安全的失败值，Windows/Linux/直发 mac 均不受影响。
//!
//! 授权判定**不读本地文件**：以 `Transaction.currentEntitlements` 为准，
//! 退款 / 家庭共享 / 换机都由 StoreKit 负责，应用侧不重复记账。

use std::sync::atomic::{AtomicI8, Ordering};

/// 本构建是否真的链接了 StoreKit shim。`license.rs` 用它做失败安全判断：
/// 渠道是 mas 但本构建没有 shim 时，不启用自研付费墙。
pub const AVAILABLE: bool = cfg!(all(target_os = "macos", feature = "storekit"));

#[cfg(all(target_os = "macos", feature = "storekit"))]
use std::ffi::{CStr, CString};
#[cfg(all(target_os = "macos", feature = "storekit"))]
use std::os::raw::{c_char, c_int};

#[cfg(all(target_os = "macos", feature = "storekit"))]
const ERROR_BUFFER_LEN: usize = 512;

/// 进程内的授权缓存：-1 未知 / 0 未购 / 1 已购。
///
/// 为什么缓存：`current_license()` 在每个写命令前都会被调用，而 StoreKit 查询
/// 是跨语言 async 调用。启动后查一次、购买/恢复后再刷新即可；运行期间
/// 退款等状态变化在下一次启动或恢复时反映。
static UNLOCKED: AtomicI8 = AtomicI8::new(-1);

/// 最近一次查询的结果；`None` 表示尚未成功查询过。
pub fn cached_unlocked() -> Option<bool> {
    match UNLOCKED.load(Ordering::Relaxed) {
        -1 => None,
        0 => Some(false),
        _ => Some(true),
    }
}

fn store_unlocked(value: bool) {
    UNLOCKED.store(i8::from(value), Ordering::Relaxed);
}

/// 强制重新查询并更新缓存（购买 / 恢复之后调用）。
pub fn refresh(product_id: &str) -> Result<bool, String> {
    let value = is_unlocked(product_id)?;
    store_unlocked(value);
    Ok(value)
}

/// 优先返回缓存；没有缓存时查询一次并写入缓存。查询失败按“未购买”处理，
/// 与 `is_unlocked` 的失败安全方向一致。
pub fn unlocked_or_query(product_id: &str) -> bool {
    if let Some(value) = cached_unlocked() {
        return value;
    }
    let value = is_unlocked(product_id).unwrap_or(false);
    store_unlocked(value);
    value
}

/// `purchase` 的结果分类。错误（含验证失败、商品不存在）走 `Err`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PurchaseOutcome {
    Purchased,
    Cancelled,
    /// 家长控制等待批准（Ask to Buy）。
    Pending,
}

#[cfg(all(target_os = "macos", feature = "storekit"))]
mod ffi {
    use std::os::raw::{c_char, c_int};

    extern "C" {
        pub fn rt_mas_is_unlocked(
            product_id: *const c_char,
            error_buffer: *mut c_char,
            error_length: c_int,
        ) -> c_int;
        pub fn rt_mas_purchase(
            product_id: *const c_char,
            error_buffer: *mut c_char,
            error_length: c_int,
        ) -> c_int;
        pub fn rt_mas_restore(error_buffer: *mut c_char, error_length: c_int) -> c_int;
        pub fn rt_mas_request_review() -> c_int;
    }
}

#[cfg(all(target_os = "macos", feature = "storekit"))]
fn read_error(buffer: &[c_char]) -> String {
    // SAFETY: shim 保证以 NUL 结尾；空串即“没有更多信息”。
    unsafe { CStr::from_ptr(buffer.as_ptr()) }
        .to_string_lossy()
        .into_owned()
}

#[cfg(all(target_os = "macos", feature = "storekit"))]
pub fn is_unlocked(product_id: &str) -> Result<bool, String> {
    let id = CString::new(product_id).map_err(|_| "product id contains a NUL byte".to_string())?;
    let mut buffer = [0 as c_char; ERROR_BUFFER_LEN];
    // SAFETY: 指针与长度均指向本栈帧内的有效缓冲区。
    let code = unsafe {
        ffi::rt_mas_is_unlocked(id.as_ptr(), buffer.as_mut_ptr(), ERROR_BUFFER_LEN as c_int)
    };
    match code {
        1 => Ok(true),
        0 => Ok(false),
        _ => Err(read_error(&buffer)),
    }
}

#[cfg(not(all(target_os = "macos", feature = "storekit")))]
pub fn is_unlocked(_product_id: &str) -> Result<bool, String> {
    Err("StoreKit shim is not part of this build".to_string())
}

#[cfg(all(target_os = "macos", feature = "storekit"))]
pub fn purchase(product_id: &str) -> Result<PurchaseOutcome, String> {
    let id = CString::new(product_id).map_err(|_| "product id contains a NUL byte".to_string())?;
    let mut buffer = [0 as c_char; ERROR_BUFFER_LEN];
    // SAFETY: 同上；shim 内部会等待系统购买面板，故调用方须在阻塞线程。
    let code = unsafe { ffi::rt_mas_purchase(id.as_ptr(), buffer.as_mut_ptr(), ERROR_BUFFER_LEN as c_int) };
    match code {
        0 => Ok(PurchaseOutcome::Purchased),
        1 => Ok(PurchaseOutcome::Cancelled),
        2 => Ok(PurchaseOutcome::Pending),
        _ => Err(read_error(&buffer)),
    }
}

#[cfg(not(all(target_os = "macos", feature = "storekit")))]
pub fn purchase(_product_id: &str) -> Result<PurchaseOutcome, String> {
    Err("StoreKit shim is not part of this build".to_string())
}

#[cfg(all(target_os = "macos", feature = "storekit"))]
pub fn restore() -> Result<(), String> {
    let mut buffer = [0 as c_char; ERROR_BUFFER_LEN];
    // SAFETY: 同上。
    let code = unsafe { ffi::rt_mas_restore(buffer.as_mut_ptr(), ERROR_BUFFER_LEN as c_int) };
    if code == 0 {
        Ok(())
    } else {
        Err(read_error(&buffer))
    }
}

#[cfg(not(all(target_os = "macos", feature = "storekit")))]
pub fn restore() -> Result<(), String> {
    Err("StoreKit shim is not part of this build".to_string())
}

/// 请求系统评分弹窗：仅 MAS 渠道调用；直发 / 其他平台是空操作并返回 false。
/// App Store 会自行节流（同一用户一年最多提示三次），调用方只在完成核心任务后触发。
#[cfg(all(target_os = "macos", feature = "storekit"))]
pub fn request_review() -> bool {
    let code = unsafe { ffi::rt_mas_request_review() };
    code == 0
}

#[cfg(not(all(target_os = "macos", feature = "storekit")))]
pub fn request_review() -> bool {
    false
}
