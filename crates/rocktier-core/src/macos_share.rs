//! macOS 系统共享菜单（Share sheet）。
//!
//! 为什么手写 Objective-C runtime 绑定，而不是引 `objc2` / `cocoa`：
//! 8 款 app 各带一份 `Cargo.lock`，CI 全程 `cargo --locked` 校验。加一个新
//! crate 就要同时重算 8 份 lock，而本机按铁律不跑 cargo —— 在这里引依赖等于
//! 把「改一次代码」变成「手工编辑 8 份 lock」，必错。`std` + `extern "C"`
//! 只用到 NSURL / NSMutableArray / NSSharingServicePicker / NSWindow 几个选择器，
//! 够用，且 lock 一个字节都不用动。
//!
//! 只碰 AppKit 的公开 API，没有私有符号 —— MAS 审核这一层是干净的。
//!
//! 调用方必须**在主线程**调 [`share_paths`]：AppKit 的视图相关调用都要求主线程，
//! 在后台线程碰 NSView 会随机崩（不一定当下崩，往往在下一帧）。
//!
//! 平台范围：只有 macOS 有这套东西。Windows / Linux 侧同名函数返回 `Err`，
//! 前端据此隐藏入口 —— 不要假装成功，那会让「点了没反应」变成「点了以为成了」。

// 整个文件只在 macOS 编译：本模块存在的唯一理由就是调 AppKit。非 macOS 的
// 同名入口在 `lib.rs` 里另写一份 stub，两边签名必须保持一致。
#![cfg(target_os = "macos")]

use std::ffi::{c_char, c_void, CString};
use std::sync::atomic::{AtomicPtr, Ordering};

type Id = *mut c_void;
type Sel = *mut c_void;

/* ── CoreGraphics 基础结构 ─────────────────────────────────────────────
 * 只声明用到的那两个。字段顺序与名字必须和系统头文件一致，
 * 改顺序等于把 x/y 和 width/height 对调 —— 编译不会报错，菜单会弹到别处。 */

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct CGPoint {
    pub x: f64,
    pub y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct CGSize {
    pub width: f64,
    pub height: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct CGRect {
    pub origin: CGPoint,
    pub size: CGSize,
}

/* ── runtime 符号 ────────────────────────────────────────────────────── */

extern "C" {
    fn objc_getClass(name: *const c_char) -> Id;
    fn sel_registerName(name: *const c_char) -> Sel;
    /// 声明成零参数是刻意为之：它的真实签名随消息变化，只能按调用点
    /// transmute 成对应的函数指针。直接调用（而不是 transmute 后用）才是 UB。
    fn objc_msgSend();
    fn objc_release(obj: Id);
    fn objc_autoreleasePoolPush() -> *mut c_void;
    fn objc_autoreleasePoolPop(pool: *mut c_void);
}

/* 消息发送的几种签名。返回值只有两类：对象指针，和 16 字节的 CGPoint。
 *
 * 为什么可以放心用同一个 `objc_msgSend` 符号：
 * - 返回值是对象指针 → 走 x0/rax；
 * - 返回值是 CGPoint（两个 double，16 字节）→ 走 xmm0/xmm1（x86_64）
 *   或 x0/x1（arm64），两个架构都在寄存器里，不需要 struct-return；
 * - 返回 void 的调用点不存在于本模块（全部返回 self 或对象）。
 * 唯一会打破这条的前提是「返回大于 16 字节的结构」，本模块刻意避开了
 * —— 比如 `-[NSView bounds]` 返回 CGRect（32 字节），在 x86_64 上必须走
 * `objc_msgSend_stret`，所以这里改用鼠标坐标换算，绕开那次调用。 */

type SendObj0 = unsafe extern "C" fn(Id, Sel) -> Id;
type SendObj1 = unsafe extern "C" fn(Id, Sel, Id) -> Id;
type SendVoid1 = unsafe extern "C" fn(Id, Sel, Id);
type SendCStr = unsafe extern "C" fn(Id, Sel, *const c_char) -> Id;
type SendPoint0 = unsafe extern "C" fn(Id, Sel) -> CGPoint;
type SendPoint1 = unsafe extern "C" fn(Id, Sel, CGPoint) -> CGPoint;
type SendPoint2 = unsafe extern "C" fn(Id, Sel, CGPoint, Id) -> CGPoint;
type SendShow = unsafe extern "C" fn(Id, Sel, CGRect, Id, usize);

#[inline]
unsafe fn send_obj0(obj: Id, sel: Sel) -> Id {
    let f = std::mem::transmute::<usize, SendObj0>(objc_msgSend as usize);
    f(obj, sel)
}

#[inline]
unsafe fn send_obj1(obj: Id, sel: Sel, arg: Id) -> Id {
    let f = std::mem::transmute::<usize, SendObj1>(objc_msgSend as usize);
    f(obj, sel, arg)
}

#[inline]
unsafe fn send_void1(obj: Id, sel: Sel, arg: Id) {
    let f = std::mem::transmute::<usize, SendVoid1>(objc_msgSend as usize);
    f(obj, sel, arg);
}

#[inline]
unsafe fn send_cstr(obj: Id, sel: Sel, arg: *const c_char) -> Id {
    let f = std::mem::transmute::<usize, SendCStr>(objc_msgSend as usize);
    f(obj, sel, arg)
}

#[inline]
unsafe fn send_point0(obj: Id, sel: Sel) -> CGPoint {
    let f = std::mem::transmute::<usize, SendPoint0>(objc_msgSend as usize);
    f(obj, sel)
}

#[inline]
unsafe fn send_point1(obj: Id, sel: Sel, arg: CGPoint) -> CGPoint {
    let f = std::mem::transmute::<usize, SendPoint1>(objc_msgSend as usize);
    f(obj, sel, arg)
}

#[inline]
unsafe fn send_point2(obj: Id, sel: Sel, a: CGPoint, b: Id) -> CGPoint {
    let f = std::mem::transmute::<usize, SendPoint2>(objc_msgSend as usize);
    f(obj, sel, a, b)
}

#[inline]
unsafe fn send_show(obj: Id, sel: Sel, rect: CGRect, view: Id, edge: usize) {
    let f = std::mem::transmute::<usize, SendShow>(objc_msgSend as usize);
    f(obj, sel, rect, view, edge);
}

/// 类名与选择器名一律来自源码字面量，取不到就是环境坏了 —— 返回空指针由
/// 调用方统一判空，不在这里 panic（一个「分享」按钮不该杀掉整个应用）。
unsafe fn cls(name: &str) -> Id {
    match CString::new(name) {
        Ok(c) => objc_getClass(c.as_ptr()),
        Err(_) => std::ptr::null_mut(),
    }
}

unsafe fn sel(name: &str) -> Sel {
    match CString::new(name) {
        Ok(c) => sel_registerName(c.as_ptr()),
        Err(_) => std::ptr::null_mut(),
    }
}

/// 上一次弹菜单用的 picker。
///
/// 不放进 autorelease pool 直接 pop：菜单是异步关闭的，池一收 picker 就没了，
/// 用户还没点选菜单已经消失。AppKit 的惯例是自己持有到下一次使用，所以这里
/// 用「建新的 → 放旧的」把滞留对象数压在 1 个以内。
static LAST_PICKER: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

/// 弹出系统共享菜单，共享给定的本地文件路径。
///
/// 空 `paths` 视为调用方错误，返回 `Err` 而不是弹一个空菜单。
///
/// # Safety
///
/// `window` 必须是当前有效的 `NSWindow` 裸指针（来自 `tauri::Window::ns_window()`），
/// 且本函数必须在**主线程**调用。指针在 AppKit 侧不归本函数持有，窗口先于本函数
/// 被销毁时的行为由调用方负责。
pub unsafe fn share_paths(window: usize, paths: &[String]) -> Result<(), String> {
    if paths.is_empty() {
        return Err("nothing to share".into());
    }
    let window = window as Id;
    if window.is_null() {
        return Err("no native window".into());
    }

    let pool = objc_autoreleasePoolPush();
    let result = share_inner(window, paths);
    objc_autoreleasePoolPop(pool);
    result
}

unsafe fn share_inner(window: Id, paths: &[String]) -> Result<(), String> {
    let url_cls = cls("NSURL");
    let array_cls = cls("NSMutableArray");
    let picker_cls = cls("NSSharingServicePicker");
    if url_cls.is_null() || array_cls.is_null() || picker_cls.is_null() {
        return Err("AppKit classes unavailable".into());
    }

    // 文件必须转成 file URL 再交给 picker。直接塞路径字符串也能弹菜单，
    // 但「邮件」「备忘录」这些服务会把它当纯文本 —— 看起来成功，收件人收到
    // 的却是一行路径。这类「静默降级」比报错更难发现。
    let items = send_obj0(array_cls, sel("array"));
    if items.is_null() {
        return Err("cannot create item array".into());
    }
    for path in paths {
        let as_c = match CString::new(path.as_str()) {
            Ok(c) => c,
            // 路径里带 NUL 不可能是合法文件路径，跳过而不是整体失败。
            Err(_) => continue,
        };
        let ns_path = send_cstr(cls("NSString"), sel("stringWithUTF8String:"), as_c.as_ptr());
        if ns_path.is_null() {
            continue;
        }
        let url = send_obj1(url_cls, sel("fileURLWithPath:"), ns_path);
        if !url.is_null() {
            send_void1(items, sel("addObject:"), url);
        }
    }

    let alloc = send_obj0(picker_cls, sel("alloc"));
    if alloc.is_null() {
        return Err("cannot allocate picker".into());
    }
    let picker = send_obj1(alloc, sel("initWithItems:"), items);
    if picker.is_null() {
        return Err("cannot create picker".into());
    }

    let view = send_obj0(window, sel("contentView"));
    if view.is_null() {
        objc_release(picker);
        return Err("window has no content view".into());
    }

    // 落点：鼠标当前所在的 view 坐标。用户点「共享」时鼠标就在按钮上，
    // 菜单因此从按钮边上弹出，符合 HIG 对 popover 落点的要求。
    // 拿不到坐标时退回 view 左下角 —— 位置不理想，但功能仍然成立。
    let origin = mouse_point_in_view(window, view);
    let rect = CGRect {
        origin,
        size: CGSize {
            width: 1.0,
            height: 1.0,
        },
    };
    // NSRectEdge: 1 = minY。arm64 上就是 u64，按 usize 传。
    send_show(
        picker,
        sel("showRelativeToRect:ofView:preferredEdge:"),
        rect,
        view,
        1,
    );

    let previous = LAST_PICKER.swap(picker, Ordering::Relaxed);
    if !previous.is_null() {
        objc_release(previous);
    }
    Ok(())
}

/// 把屏幕坐标（左下原点）换算到 `view` 的坐标系（也是左下原点）。
///
/// 三步都在做同一件事：`NSEvent mouseLocation` 给的是全局屏幕坐标，
/// `showRelativeToRect:` 要的是 view 内的坐标，中间隔着窗口这一层。
unsafe fn mouse_point_in_view(window: Id, view: Id) -> CGPoint {
    let event_cls = cls("NSEvent");
    if event_cls.is_null() {
        return CGPoint::default();
    }
    let screen = send_point0(event_cls, sel("mouseLocation"));
    let in_window = send_point1(window, sel("convertPointFromScreen:"), screen);
    send_point2(
        view,
        sel("convertPoint:fromView:"),
        in_window,
        std::ptr::null_mut(),
    )
}
