//! `sheet-rescue` 的 wasm32 边界。
//!
//! # 这个 crate 只做一件事：把字节帧递进递出
//! 读数判据、样式派生、包重建全在 `crates/sheet-rescue` 内核里，这里**一个判据
//! 都不写**。理由和 Table 那条一样：同一规则出现第二份，两边就会漂。
//!
//! # 结果帧（`sr_rescue` 返回的 handle 指向的字节，全部小端）
//! ```text
//! u32  abi        恒为 1
//! u32  status     0 成功 / 1 非 xlsx / 2 无工作表 / 3 XML 或打包坏 / 4 入参为空
//! str  message    status != 0 时是人能读的原因（内核 Error 的 Display 文本）
//! u32  sheets     扫过的工作表数
//! u32  locked     被锁成文本的单元格数
//! u32  truncated  明细是否被 MAX_CHANGES 截断（0/1）
//! u32  changes    明细条数，随后每条依次是
//!     str sheet, str cell, str value, str reason
//! u32  xlsx_len   修复后的 xlsx 字节数
//! u8[xlsx_len] xlsx
//! ```
//! `str` = `u32` 字节长度 + 原始 UTF-8 字节（**不做任何转义**，所以 JS 侧直接
//! `TextDecoder` 就拿到原样文本，表名里有引号或中文都不受影响）。
//! `reasons` 汇总不编码——它能从明细自己聚合，少一份口径就少一处会漂的地方。
//!
//! # 调用方契约
//! - `sr_alloc` 出来的内存必须交给 `sr_free` 归还，否则泄漏在 wasm 线性内存里。
//! - `sr_frame_ptr` 返回的指针在该 handle 被 `sr_frame_free` 之前有效；
//!   期间别再调 `sr_rescue` 去动同一 handle（不会发生：每次 rescue 发新 handle）。
//! - **panic 不接**：`wasm32-unknown-unknown` 没有 EH 胶水，`catch_unwind` 兜不住
//!   跨界展开，真 panic 就是 JS 侧的一个 trap。内核的错误全是 `Result`，
//!   页面侧另有 >50 MB 与非 xlsx 前置守卫。

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::mem::ManuallyDrop;
use std::slice;

use sheet_rescue::{rescue, Error};

const ABI: u32 = 1;
const ST_OK: u32 = 0;
const ST_NOT_XLSX: u32 = 1;
const ST_NO_WORKSHEET: u32 = 2;
const ST_MALFORMED: u32 = 3;
const ST_EMPTY_INPUT: u32 = 4;

/// handle -> 结果帧。单线程模型（一个 Worker 一份实例），所以 thread_local 足够，
/// 不需要 `Send`/`Sync`，也不引入锁。
struct Store {
    next: u32,
    frames: BTreeMap<u32, Vec<u8>>,
}

thread_local! {
    // `const` 块是 clippy::missing_const_for_thread_local 要求的（-D warnings 下致命），
    // 顺带走更快的一次性初始化路径。
    static STORE: RefCell<Store> = const {
        RefCell::new(Store {
            next: 1,
            frames: BTreeMap::new(),
        })
    };
}

fn push_u32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn push_str(out: &mut Vec<u8>, text: &str) {
    push_u32(out, text.len() as u32);
    out.extend_from_slice(text.as_bytes());
}

/// 帧的头部布局固定，先占位再回填会需要两次遍历，这里直接一次成型：
/// `status`/`message` 决定后面还有没有内容。
fn frame_error(status: u32, message: &str) -> Vec<u8> {
    let mut out = Vec::new();
    push_u32(&mut out, ABI);
    push_u32(&mut out, status);
    push_str(&mut out, message);
    push_u32(&mut out, 0);
    push_u32(&mut out, 0);
    push_u32(&mut out, 0);
    push_u32(&mut out, 0);
    push_u32(&mut out, 0);
    out
}

fn frame_ok(output: &sheet_rescue::Output) -> Vec<u8> {
    let report = &output.report;
    let mut out = Vec::with_capacity(output.bytes.len() + 64 + report.changes.len() * 48);
    push_u32(&mut out, ABI);
    push_u32(&mut out, ST_OK);
    push_str(&mut out, "");
    push_u32(&mut out, report.sheets as u32);
    push_u32(&mut out, report.locked as u32);
    // bool 直接 `as u32` 会撞 clippy::bool_to_int_with_if（style，默认 warn），
    // 而这条链的 clippy 是 -D warnings。
    push_u32(&mut out, if report.truncated { 1 } else { 0 });
    push_u32(&mut out, report.changes.len() as u32);
    for change in &report.changes {
        push_str(&mut out, &change.sheet);
        push_str(&mut out, &change.cell);
        push_str(&mut out, &change.value);
        push_str(&mut out, change.reason);
    }
    push_u32(&mut out, output.bytes.len() as u32);
    out.extend_from_slice(&output.bytes);
    out
}

fn insert_frame(frame: Vec<u8>) -> u32 {
    STORE.with(|store| {
        let mut store = store.borrow_mut();
        let handle = store.next;
        store.next = store.next.wrapping_add(1).max(1);
        store.frames.insert(handle, frame);
        handle
    })
}

/// ABI 版本，页面启动时先核对它，对不上就明确报错而不是把帧读歪。
#[no_mangle]
pub extern "C" fn sr_abi_version() -> u32 {
    ABI
}

/// 给 JS 一块放输入文件的线性内存。用完必须 `sr_free`。
#[no_mangle]
pub extern "C" fn sr_alloc(len: u32) -> *mut u8 {
    // ManuallyDrop 而不是 mem::forget：后者会撞 clippy::mem_forget（style，默认 warn），
    // 而这条链的 clippy 是 -D warnings；所有权交给调用方这件事本来就该写明白。
    let mut buf = ManuallyDrop::new(vec![0u8; len as usize]);
    buf.as_mut_ptr()
}

/// 归还 `sr_alloc` 的内存。`len` 必须是当初申请的那个数。
///
/// # Safety
/// `ptr`/`len` 必须来自一次未归还的 `sr_alloc`。
#[no_mangle]
pub unsafe extern "C" fn sr_free(ptr: *mut u8, len: u32) {
    if ptr.is_null() {
        return;
    }
    drop(Vec::from_raw_parts(ptr, len as usize, len as usize));
}

/// 跑一次修复。返回结果帧的 handle（非 0），JS 用 `sr_frame_*` 读。
///
/// # Safety
/// `ptr`/`len` 必须来自一次未归还的 `sr_alloc`，且指向完整输入。
#[no_mangle]
pub unsafe extern "C" fn sr_rescue(ptr: *const u8, len: u32) -> u32 {
    if ptr.is_null() || len == 0 {
        return insert_frame(frame_error(ST_EMPTY_INPUT, &format!("EMPTY_INPUT {len}")));
    }
    let input = slice::from_raw_parts(ptr, len as usize);
    let frame = match rescue(input) {
        Ok(output) => frame_ok(&output),
        Err(Error::NotXlsx) => frame_error(ST_NOT_XLSX, &Error::NotXlsx.to_string()),
        Err(Error::NoWorksheet) => frame_error(ST_NO_WORKSHEET, &Error::NoWorksheet.to_string()),
        Err(Error::Malformed(detail)) => frame_error(ST_MALFORMED, &detail),
    };
    insert_frame(frame)
}

/// 帧长度；handle 不存在返回 0。
#[no_mangle]
pub extern "C" fn sr_frame_len(handle: u32) -> u32 {
    STORE.with(|store| {
        store
            .borrow()
            .frames
            .get(&handle)
            .map(|frame| frame.len() as u32)
            .unwrap_or(0)
    })
}

/// 帧首地址；handle 不存在返回空指针。指针在 `sr_frame_free` 前有效。
#[no_mangle]
pub extern "C" fn sr_frame_ptr(handle: u32) -> *const u8 {
    STORE.with(|store| {
        store
            .borrow()
            .frames
            .get(&handle)
            .map(|frame| frame.as_ptr())
            .unwrap_or(std::ptr::null())
    })
}

/// 释放结果帧。大文件修复后那几 MB 全靠这一步还回去，否则多跑几次就顶满内存。
#[no_mangle]
pub extern "C" fn sr_frame_free(handle: u32) {
    STORE.with(|store| {
        store.borrow_mut().frames.remove(&handle);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use sheet_rescue::{Change, Output, Report};

    /// 按模块文档声明的顺序逐字段读帧，等价于 JS 侧的解帧循环。
    struct Reader<'a> {
        frame: &'a [u8],
        at: usize,
    }

    impl<'a> Reader<'a> {
        fn new(frame: &'a [u8]) -> Self {
            Self { frame, at: 0 }
        }
        fn next_u32(&mut self) -> u32 {
            let bytes = [
                self.frame[self.at],
                self.frame[self.at + 1],
                self.frame[self.at + 2],
                self.frame[self.at + 3],
            ];
            self.at += 4;
            u32::from_le_bytes(bytes)
        }
        fn next_text(&mut self) -> &'a str {
            let len = self.next_u32() as usize;
            let text = std::str::from_utf8(&self.frame[self.at..self.at + len]).unwrap();
            self.at += len;
            text
        }
        fn rest(&self) -> &'a [u8] {
            &self.frame[self.at..]
        }
    }

    #[test]
    fn error_frame_carries_status_and_message() {
        let frame = frame_error(ST_NOT_XLSX, "NOT_XLSX");
        let mut reader = Reader::new(&frame);
        assert_eq!(reader.next_u32(), ABI);
        assert_eq!(reader.next_u32(), ST_NOT_XLSX);
        assert_eq!(reader.next_text(), "NOT_XLSX");
        // 出错时后面五个计数全为 0，页面照读即可，不必分支
        for _ in 0..5 {
            assert_eq!(reader.next_u32(), 0);
        }
        assert_eq!(reader.rest(), &[][..]);
    }

    fn report() -> Report {
        Report {
            sheets: 2,
            locked: 3,
            reasons: vec![("LEADING_ZERO", 3)],
            changes: vec![
                Change {
                    sheet: "Sheet1".into(),
                    cell: "B7".into(),
                    value: "00123".into(),
                    reason: "LEADING_ZERO",
                },
                Change {
                    sheet: "票'据".into(),
                    cell: "A1".into(),
                    value: "1e5".into(),
                    reason: "LEADING_ZERO",
                },
            ],
            truncated: true,
        }
    }

    /// 明细必须整条读回来，表名里的引号和中文都不能被转义掉——一旦错位，
    /// 页面列出的就是「另一个格子」。
    #[test]
    fn ok_frame_is_readable_field_by_field() {
        let output = Output {
            bytes: vec![b'P', b'K', 3, 4],
            report: report(),
        };
        let frame = frame_ok(&output);
        let mut reader = Reader::new(&frame);
        assert_eq!(reader.next_u32(), ABI);
        assert_eq!(reader.next_u32(), ST_OK);
        assert_eq!(reader.next_text(), "");
        assert_eq!(reader.next_u32(), 2);
        assert_eq!(reader.next_u32(), 3);
        assert_eq!(reader.next_u32(), 1);
        assert_eq!(reader.next_u32(), 2);
        for (sheet, cell, value, reason) in [
            ("Sheet1", "B7", "00123", "LEADING_ZERO"),
            ("票'据", "A1", "1e5", "LEADING_ZERO"),
        ] {
            assert_eq!(reader.next_text(), sheet);
            assert_eq!(reader.next_text(), cell);
            assert_eq!(reader.next_text(), value);
            assert_eq!(reader.next_text(), reason);
        }
        assert_eq!(reader.next_u32(), 4);
        assert_eq!(reader.rest(), &output.bytes[..]);
    }

    #[test]
    fn frames_are_reachable_by_handle_until_freed() {
        let handle = insert_frame(frame_error(ST_MALFORMED, "MALFORMED: x"));
        assert_ne!(handle, 0);
        assert_eq!(sr_frame_len(handle), frame_error(ST_MALFORMED, "MALFORMED: x").len() as u32);
        let ptr = sr_frame_ptr(handle);
        assert!(!ptr.is_null());
        assert_eq!(unsafe { *ptr }, ABI as u8);
        sr_frame_free(handle);
        assert_eq!(sr_frame_len(handle), 0);
        assert!(sr_frame_ptr(handle).is_null());
        assert_eq!(sr_frame_len(0), 0, "0 号 handle 永远不存在");
    }
}
