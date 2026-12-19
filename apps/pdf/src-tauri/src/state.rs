//! Application state.
//!
//! A single document is open at a time — that is the whole editing model for
//! v0.1, and it keeps the UI honest. `PdfDocument` is `Send + Sync` (pdfium
//! serialises access internally), but we still wrap it in a `Mutex` so that
//! every command sees a consistent document.

use std::sync::Mutex;

use pdfium_render::prelude::*;

/// Single undo/redo snapshot paired with a stable action key for UI labels.
pub struct HistoryEntry {
    pub bytes: Vec<u8>,
    pub label: String,
}

pub struct OpenDoc {
    /// `'static` because it borrows the process-wide `Pdfium` instance.
    pub document: PdfDocument<'static>,
    pub path: String,
    /// Whether the file carried password protection when we opened it.
    ///
    /// pdfium does not tell us, and it never writes encryption back out. Without
    /// this flag, "save" on a protected document quietly produced an unprotected
    /// file — the user believes their file still has its password, and it does
    /// not. Recorded once at open time by reading the trailer with lopdf.
    pub was_encrypted: bool,
    pub dirty: bool,
    /// 磁盘上的文件带密码学签名。整份重写会毁掉签名，因此除「追加签名」外
    /// 一切编辑都必须拒绝（save 由 SIGNED_READ_ONLY 硬拦）。
    pub read_only: bool,
    /// 打开时检出签名对象的个数（不是验签结果，验签在验证页按需跑）。
    pub signature_count: usize,
    /// Byte snapshots taken before each mutation (newest last).
    pub undo: Vec<HistoryEntry>,
    /// Snapshots popped by undo, available again via redo (newest last).
    pub redo: Vec<HistoryEntry>,
    /// Radio groups the user explicitly cleared, by field name.
    ///
    /// pdfium cannot unselect a radio button (see `formclear.rs` for why, and
    /// what pdfium-render keeps out of reach), so the request is recorded here
    /// and applied to the file when it is written. Re-checking a group removes
    /// its name again. Stale entries are harmless: `clear_radio_groups` ignores
    /// names that do not belong to a radio group.
    pub radio_clears: std::collections::BTreeSet<String>,
}

pub struct AppState {
    pub doc: Mutex<Option<OpenDoc>>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            doc: Mutex::new(None),
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}
