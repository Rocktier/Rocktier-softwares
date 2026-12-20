//! `sheet-rescue` 的 wasm32 边界。
//!
//! # 这个 crate 只做一件事：把字节帧递进递出
//! 读数判据、样式派生、包重建全在 `crates/sheet-rescue` 内核里，这里**一个判据
//! 都不写**。理由和 Table 那条一样：同一规则出现第二份，两边就会漂。
//!
//! # 结果帧（`sr_rescue` 返回的 `Uint8Array` 内容，全部小端）
//! ```text
//! u32  abi        恒为 3
//! u32  status     0 成功 / 1 非 xlsx 也非 xls / 2 无工作表 / 3 结构坏 / 4 入参为空
//! str  message    status != 0 时是人能读的原因（内核 Error 的 Display 文本）
//! u32  sheets     扫过的工作表数
//! u32  locked     被锁成文本的单元格数
//! u32  images     被抬成浮动图片的格内嵌图数（老 .xls 转换时是摆好的图片张数）
//! u32  converted  输入是老 .xls、整份转成了 .xlsx（0/1）
//! u32  truncated  明细是否被 MAX_CHANGES 截断（0/1）
//! u32  changes    明细条数，随后每条依次是
//!     str sheet, str cell, str value, str reason
//! u32  xlsx_len   修复/转换后的 xlsx 字节数
//! u8[xlsx_len] xlsx
//! ```
//! `str` = `u32` 字节长度 + 原始 UTF-8 字节（**不做任何转义**，所以 JS 侧直接
//! `TextDecoder` 就拿到原样文本，表名里有引号或中文都不受影响）。
//! `reasons` 汇总不编码——它能从明细自己聚合，少一份口径就少一处会漂的地方。
//! 页面按顺序读到底即可：`tools/verify-wasm.mjs` 断言「读完正好消耗整帧」，
//! 布局一旦漂，CI 当场红，不会让用户看到错位的单元格。
//!
//! # 为什么走 wasm-bindgen，而不是手写 `extern "C"` + 裸 `WebAssembly.instantiate`
//! 裸边界本来更合页面口味（单文件、零胶水、`fetch().arrayBuffer()` 直接实例化），
//! 但 `zip` 9.x 起在 `cfg(target_arch = "wasm32")` 上**非可选**地依赖
//! `getrandom` 且强开 `wasm_js`（9.8.2 / 9.9.0 / 9.10.0 三个版本的发布清单实测一致，
//! 首版 CI 产物因此带出 6 个 `__wbindgen_*` host import，裸实例化直接抛）。
//! 内核必须留在 zip 9（与 apps/table 已解析的那份对齐，否则同一个二进制里出现两个 zip），
//! 所以这条链接受 wasm-bindgen 生成的胶水，而不是去 patch 掉一个随机数 crate。
//!
//! # 调用方契约
//! - `sr_rescue` 进出都是 JS 拥有的拷贝：`&[u8]` 进来时 wasm 复制一份，
//!   返回的 `Vec<u8>` 交出去时也复制一份。50 MB 上限因此是**页面侧**的前置守卫。
//! - **panic 不接**：`wasm32-unknown-unknown` 没有 EH 胶水，真 panic 就是 JS 侧
//!   的一个 trap。内核的错误全是 `Result`，页面侧另有 >50 MB 与扩展名前置守卫。

use sheet_rescue::{rescue, Error};
use wasm_bindgen::prelude::*;

const ABI: u32 = 3;
const ST_OK: u32 = 0;
const ST_NOT_XLSX: u32 = 1;
const ST_NO_WORKSHEET: u32 = 2;
const ST_MALFORMED: u32 = 3;
const ST_EMPTY_INPUT: u32 = 4;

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
    push_u32(&mut out, report.images as u32);
    // bool 直接 `as u32` 会撞 clippy::bool_to_int_with_if（style，默认 warn），
    // 而这条链的 clippy 是 -D warnings。
    push_u32(&mut out, if report.converted { 1 } else { 0 });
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

/// ABI 版本，页面启动时先核对它，对不上就明确报错而不是把帧读歪。
#[wasm_bindgen]
pub fn sr_abi_version() -> u32 {
    ABI
}

/// 分派 + 成帧，和 wasm 边界分开写：host 的 `cargo test` 走这个函数，
/// 不依赖 wasm-bindgen 的宏在非 wasm target 上生成的那层 shim。
fn rescue_frame(input: &[u8]) -> Vec<u8> {
    if input.is_empty() {
        return frame_error(ST_EMPTY_INPUT, "EMPTY_INPUT 0");
    }
    match rescue(input) {
        Ok(output) => frame_ok(&output),
        Err(Error::NotXlsx) => frame_error(ST_NOT_XLSX, &Error::NotXlsx.to_string()),
        Err(Error::NoWorksheet) => frame_error(ST_NO_WORKSHEET, &Error::NoWorksheet.to_string()),
        Err(Error::Malformed(detail)) => frame_error(ST_MALFORMED, &detail),
    }
}

/// 修一次：进 `.xlsx` / `.xls` 字节，出结果帧字节（布局见模块文档）。
/// 空输入由边界自己判，内核只吃 `Result`；`reasons` 不在帧里，页面从明细聚合。
#[wasm_bindgen]
pub fn sr_rescue(input: &[u8]) -> Vec<u8> {
    rescue_frame(input)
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
        // 出错时后面七个计数全为 0（含最后的 xlsx_len），页面照读即可，不必分支
        for _ in 0..7 {
            assert_eq!(reader.next_u32(), 0);
        }
        assert_eq!(reader.rest(), &[][..]);
    }

    fn report() -> Report {
        Report {
            sheets: 2,
            locked: 3,
            images: 1,
            converted: true,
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
        assert_eq!(reader.next_u32(), 1);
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

    /// 边界自己的两条前置分支必须成帧，不能把空输入或 CSV 递进内核再指望它报错。
    #[test]
    fn guard_branches_frame_before_the_kernel_runs() {
        let empty = rescue_frame(&[]);
        let mut reader = Reader::new(&empty);
        assert_eq!(reader.next_u32(), ABI);
        assert_eq!(reader.next_u32(), ST_EMPTY_INPUT);
        assert_eq!(reader.next_text(), "EMPTY_INPUT 0");

        let csv = rescue_frame(b"name,qty\ncn,1\n");
        let mut reader = Reader::new(&csv);
        assert_eq!(reader.next_u32(), ABI);
        assert_eq!(reader.next_u32(), ST_NOT_XLSX);
        assert_eq!(reader.next_text(), "NOT_XLSX");
    }
}
