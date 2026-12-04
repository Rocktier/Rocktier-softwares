/**
 * Rocktier Write v1.1 — Multi-document workspace.
 * Refactored from single-doc: maintains docs[] + activeId.
 * Integrates: TabBar, CodeMirror (window.__cmView), FindReplace, Theme, i18n, update check.
 */
import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { ViewSwitch } from "./components/ViewSwitch";
import { Toolbar } from "./components/Toolbar";
import { Editor } from "./components/Editor";
import { ChapterTree } from "./components/ChapterTree";
import { WorkspaceStats } from "./components/WorkspaceStats";
import { FindReplace } from "./components/FindReplace";
import { StatusBar } from "./components/StatusBar";
import { TabBar, type TabDoc } from "./components/TabBar";
import { Preview } from "./components/Preview";
import { RichTextEditor } from "./components/RichTextEditor";
import type { ViewMode } from "./components/ViewSwitch";
import { FrontmatterPanel } from "./components/FrontmatterPanel";
import { LicenseDialog } from "./components/LicenseDialog";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { UpdateDialog } from "./components/UpdateDialog";
import { DraftCompare } from "./components/DraftCompare";
import { licenseStatus, onLicenseExpired, isLicenseExpiredError, revalidateLicence, type LicenseInfo } from "./services/license";
import { checkForUpdates, currentVersion, type UpdateResult, type UpdateState } from "./services/updates";
import { useTheme } from "./hooks/useTheme";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import {
  openFile, saveFile, saveFileAs, normalizeEol, applyEol, readSavedContent, type Eol, sharePath } from "./services/file";
import { exists, readTextFile, stat } from "@tauri-apps/plugin-fs";
import { WELCOME_DOCUMENT, type MarkdownDocument } from "./types/index";
import { setUiLang, t, useUiLang } from "./i18n";
import { CommandPalette } from "./components/CommandPalette";
import { HAS_SHARE_SHEET } from "./family-core";
import type { PaletteCommand } from "./family-core";
import { extractFrontmatter } from "./services/markdown";
import { convertHan } from "./services/hanVariant";

/** toast 语气。error 必须同时改变配色、存活时长、可点击关闭与 aria role（家族铁律 7）。 */
type ToastTone = "info" | "success" | "error";

/* 2026-10-04 键改名：家族命名空间统一用「.」，此前 Write 用的是 "rocktier-write-…"（连字符）。
 * 改名只为跨产品一致，不该顺手清掉用户已选的偏好 —— 所以读取处仍回落旧键。旧键不删。 */
// 只写键（仅 setItem/removeItem，无读取点）—— 改名无需迁移数据，故不留 legacy 常量。
/* toast 离场时长（毫秒），必须与 --dur-exit 同值（2026-11-29，R1）。 */
const TOAST_EXIT_MS = 200;

const LAST_PATH_KEY = "rocktier.last-path";
const RECENT_KEY = "rocktier.write.recent";
const RECENT_KEY_LEGACY = "rocktier-write-recent";
const VIEW_MODE_KEY = "rocktier.write.view-mode";
const VIEW_MODE_KEY_LEGACY = "rocktier-write-view-mode";
const TYPEWRITER_KEY = "rocktier.write.typewriter";
const TYPEWRITER_KEY_LEGACY = "rocktier-write-typewriter";
const RECENT_MAX = 5;

/** 打包时写死，与 tag 同源 —— 不会出现系统里装着新版本而代码里写着旧版本的错位。 */
const APP_VERSION = currentVersion();
// Untitled documents have no path; recovery entries are keyed per-tab id so
// three unsaved drafts no longer overwrite each other into a single slot.
const UNTITLED_PREFIX = "__untitled__:";
const untitledKey = (id: string) => `${UNTITLED_PREFIX}${id}`;

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * 把后端 `Err(String)` / fs 插件抛的错变成一句可读的原因，用于 toast。
 *
 * 此前打开与保存失败一律只有「无法读取文件」「保存失败：无法写入文件」两句，
 * errno 与路径全被吞掉 —— Markdown 在 1.0.26 被 Apple 按 2.1(a) 拒时，
 * 截图里只有那句话，没人判断得出是沙盒权限、只读盘还是路径不对。Write 侧
 * 同一个坑一直没补（Markdown 的 errorReason 见 apps/markdown/src/App.tsx）。
 *
 * 原样带出，超长才截断：WebView2 / WKWebView 的错误串常把 errno 写在末尾，
 * 从头部截断会恰好把最有用的部分切掉，所以超过阈值时保留首尾。
 */
function errorReason(e: unknown): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : String(e ?? "");
  const s = raw.trim();
  if (!s) return "";
  if (s.length <= 180) return s;
  return `${s.slice(0, 120)}…${s.slice(-50)}`;
}

/**
 * 有原因就带原因的 toast，没有原因就退回笼统那句。
 * 不使用 `reason ? detail : plain` 的三元散落在每个 catch 里 —— 一处写错
 * 就会把 `{reason}` 原样连同花括号显示给用户。
 */
function failMessage(reason: string, detailKey: string, plainKey: string): string {
  return reason ? t(detailKey, { reason }) : t(plainKey);
}

/** 关窗确认的三个出口：保存并关闭 / 不保存直接关 / 留在窗口里。 */
type CloseChoice = "save" | "discard" | "cancel";
const MARKDOWN_EXTS = ["md", "markdown", "mdown", "mkd", "txt", "text"];
const DOCX_EXTS = ["docx"];

function baseName(path: string): string {
  return path.split(/[/\\]/).pop() || "Untitled";
}

/** Unique identity for a document. See MarkdownDocument.id — the path used to
 *  double as the tab id, which broke as soon as two untitled docs were open. */
const newDocId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// Generated once per app load so the boot document and initial activeId agree.
const BOOT_DOC_ID = newDocId();

export default function App() {
  const { mode: themeMode, cycleTheme } = useTheme();
  const lang = useUiLang();

  // ── Multi-doc state ──────────────────────────────────────────────
  const [docs, setDocs] = useState<MarkdownDocument[]>([
    { id: BOOT_DOC_ID, path: null, content: WELCOME_DOCUMENT, modified: false },
  ]);
  const [activeId, setActiveId] = useState<string>(BOOT_DOC_ID);

  const [sidebar, setSidebar] = useState(true);
  const [toast, setToast] = useState<{ msg: string; tone: ToastTone } | null>(null);
  /** 离场标记：先播 --dur-exit 再卸载，见 dismissToast。 */
  const [toastLeaving, setToastLeaving] = useState(false);
  const [findReplaceOpen, setFindReplaceOpen] = useState(false);
  const [compare, setCompare] = useState<{ saved: string } | null>(null);
  const [cursorLine, setCursorLine] = useState(1);
  const [focusMode, setFocusMode] = useState<"off" | "paragraph" | "sentence">("off");
  const [wordGoal, setWordGoal] = useState(0);
  const [sessionStart] = useState(() => Date.now());
  const [cmReady, setCmReady] = useState(false);
  /* 视图三态：rich（Tiptap 富文本）/ source（CodeMirror 源码）/ preview（预览）。
   *
   * 默认 **rich**（所见即所得）：这是富文本改造的目的，也是绝大多数新用户唯一会用
   * 的视图 —— 把不熟 markdown 的人挡在语法外面，比让他们先学语法再写更合算。
   * 源码与预览都在，熟手随时可切，所以默认给谁都不封死路。
   * ⚠️ 这一行改回 "source" 只需改这里，但请连带改台账里的默认视图结论。
   *
   * 兼容老用户：旧键只存过 "edit"（源码）/ "preview"，映射到新枚举即可 ——
   * 不因为新增一个视图就把老用户的源码视图偏好重置掉。 */
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    const saved = localStorage.getItem(VIEW_MODE_KEY) ?? localStorage.getItem(VIEW_MODE_KEY_LEGACY);
    if (saved === "preview") return "preview";
    if (saved === "source" || saved === "edit") return "source";
    if (saved === "rich") return "rich";
    return "rich"; // 从未选过 → 富文本
  });
  // Persist view mode preference across sessions
  useEffect(() => { localStorage.setItem(VIEW_MODE_KEY, viewMode); }, [viewMode]);
  const [fmOpen, setFmOpen] = useState(false);
  const [recentItems, setRecentItems] = useState<string[]>([]);
  const refreshRecent = useCallback(() => {
    try {
      setRecentItems(JSON.parse((localStorage.getItem(RECENT_KEY) ?? localStorage.getItem(RECENT_KEY_LEGACY)) || "[]"));
    } catch { /* */ }
  }, []);
  useEffect(() => { refreshRecent(); }, [refreshRecent]);

  // Typewriter scrolling（光标锁视口 40%）：独立于 Focus Mode 的开关（W-P1-02）
  const [typewriter, setTypewriter] = useState(() => (localStorage.getItem(TYPEWRITER_KEY) ?? localStorage.getItem(TYPEWRITER_KEY_LEGACY)) === "1");
  // Persist typewriter preference across sessions
  useEffect(() => { localStorage.setItem(TYPEWRITER_KEY, typewriter ? "1" : "0"); }, [typewriter]);

  // 保存状态可见化（W-P1-09）：最近一次手动保存时间（按标签）+ 当前标签草稿自动保存时间
  const [savedAtMap, setSavedAtMap] = useState<Record<string, number>>({});
  const [draftAt, setDraftAt] = useState<number | null>(null);
  useEffect(() => { setDraftAt(null); }, [activeId]);

  const toastRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const checkingRef = useRef(false);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedRef = useRef<Map<string, string>>(new Map());
  const lastPathRef = useRef<string | null>(null);
  const lastTypeRef = useRef(0); // 最近一次击 tick（供外改轮询避让打字间隙，W-P1-04）
  const [chapterGoals, setChapterGoals] = useState<Map<string, Record<number, number>>>(new Map());
  const eolRef = useRef<Map<string, Eol>>(new Map());

  // 授权（家族 L6）：状态轮询 + 对话框开关。null = 尚未取到（或浏览器 dev）。
  const [license, setLicense] = useState<LicenseInfo | null>(null);
  const [licenseOpen, setLicenseOpen] = useState(false);

  // Derive active doc for convenience
  const activeDoc = useMemo(
    () => docs.find((d) => d.id === activeId) ?? docs[0],
    [docs, activeId],
  );

  const setActiveDoc = useCallback((updater: (d: MarkdownDocument) => MarkdownDocument) => {
    setDocs((prev) => {
      const id = activeId;
      return prev.map((d) => (d.id === id ? updater(d) : d));
    });
  }, [activeId]);

  // Count words in a string (CJK + alphanumeric) — shared helper
  const countWords = useCallback((text: string): number => {
    const t = text.trim();
    if (!t) return 0;
    const cn = (t.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
    const en = (t.match(/[a-zA-Z0-9_]+/g) || []).length;
    return cn + en;
  }, []);

  const stats = useMemo(() => {
    const text = activeDoc.content.trim();
    if (!text) return { words: 0, minutes: 0, chars: 0 };
    const words = countWords(text);
    const cn = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
    const ratio = words > 0 ? cn / words : 0;
    const wpm = 350 + ratio * 150;
    const minutes = words === 0 ? 0 : Math.max(1, Math.ceil(words / wpm));
    return { words, minutes, chars: text.length };
  }, [activeDoc.content, countWords]);

  // Workspace-wide aggregations (v1.1.x)
  const { totalWords, completedDocs } = useMemo(() => {
    let tw = 0;
    let cd = 0;
    for (const d of docs) {
      const w = countWords(d.content);
      tw += w;
      if (wordGoal > 0 && w >= wordGoal) cd++;
    }
    return { totalWords: tw, completedDocs: cd };
  }, [docs, countWords, wordGoal]);

  const extractHeadings = useCallback((content: string) => {
    const lines = content.split("\n");
    const headings: Array<{ level: number; text: string; line: number }> = [];
    let inCode = false;
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*(```|~~~)/.test(lines[i])) { inCode = !inCode; continue; }
      if (inCode) continue;
      const m = lines[i].match(/^(#{1,3})\s+(.+)$/);
      if (m) headings.push({ level: m[1].length, text: m[2].replace(/\s+#+$/, "").trim(), line: i + 1 });
    }
    return headings;
  }, []);

  const headings = useMemo(() => extractHeadings(activeDoc.content), [activeDoc.content, extractHeadings]);

  const currentChapter = useMemo(() => {
    if (!headings.length) return "";
    let ch = headings[0].text;
    for (const h of headings) { if (h.line <= cursorLine) ch = h.text; else break; }
    return ch;
  }, [headings, cursorLine]);

  /* toast 分三种语气。此前成功与失败共用一个 .toast class、2.5 秒消失，
     「Saved」和「Save failed: could not write file」长得一模一样 ——
     用户会以为文档存好了。这是数据层面的误导，优先级高于任何视觉问题（家族铁律 7）。
     失败还必须活得更久：错误提示消失得比成功快，是最常见的反模式。 */
  /* 离场两段式：先挂 .rt-leaving 播 200ms 淡出，再真正卸载。直接 setToast(null)
     会让元素瞬间消失 —— 没了下一帧，CSS 动画来不及播。 */
  const dismissToast = useCallback(() => {
    setToastLeaving(true);
    toastRef.current = setTimeout(() => {
      setToast(null);
      setToastLeaving(false);
    }, TOAST_EXIT_MS);
  }, []);

  const showToast = useCallback((msg: string, tone: ToastTone = "info") => {
    setToastLeaving(false);
    setToast({ msg, tone });
    if (toastRef.current) clearTimeout(toastRef.current);
    const ttl = tone === "error" ? 6000 : 2500;
    toastRef.current = setTimeout(() => dismissToast(), ttl);
  }, [dismissToast]);

  // 草稿对比：读磁盘上的已保存版本，与当前内容做 diff（jsdiff）。
  // 无未保存改动时直接 toast，不打断写作流。
  const openCompare = useCallback(async () => {
    const target = docs.find((d) => d.id === activeId) ?? docs[0];
    if (!target?.path) { showToast(t("compare.noFile"), "error"); return; }
    try {
      const saved = await readSavedContent(target.path);
      if (saved === target.content) { showToast(t("compare.identical")); return; }
      setCompare({ saved });
    } catch {
      showToast(t("compare.readFailed"), "error");
    }
  }, [docs, activeId, showToast]);

  // 简繁转换：正文照转，代码块 / 行内代码 / 链接地址 / frontmatter 由 hanVariant 保护。
  // 源码视图走 CodeMirror 事务，撤销栈还在；富文本与预览视图只能整篇替换 ——
  // Tiptap 的 setContent 本来就会重建文档（richTextSync 同理），撤销栈在那里
  // 也不存在，所以不假装能撤。
  const convertVariant = useCallback(
    async (direction: "s2t" | "t2s") => {
      const target = docs.find((d) => d.id === activeId) ?? docs[0];
      if (!target) return;
      try {
        const { text, changed } = await convertHan(target.content, direction);
        if (!changed) {
          showToast(t("toast.convertNoChange"));
          return;
        }
        const cm = (window as unknown as {
          __cmView?: {
            state: { doc: { length: number } };
            dispatch: (spec: unknown) => void;
          };
        }).__cmView;
        if (viewMode === "source" && cm) {
          cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: text } });
        } else {
          setActiveDoc((d) => ({ ...d, content: text, modified: true }));
        }
        showToast(
          t(direction === "s2t" ? "toast.toTraditional" : "toast.toSimplified"),
          "success",
        );
      } catch {
        showToast(t("toast.convertFailed"), "error");
      }
    },
    [docs, activeId, setActiveDoc, showToast, viewMode],
  );

  // ── License（家族 L6）：读一次试用状态；写操作被拦时由 Rust 发 license-expired
  //    事件（命令层统一发，界面不用在每个 catch 里各判一次），这里弹激活对话框并
  //    刷新状态。前端另有兜底：invoke 错误串含 LICENSE_EXPIRED 也开对话框。──
  const refreshLicense = useCallback(() => {
    if (!isTauri) return;
    licenseStatus()
      .then(setLicense)
      .catch(() => setLicense(null));
  }, []);

  const openLicense = useCallback(() => {
    setLicenseOpen(true);
    refreshLicense();
  }, [refreshLicense]);
  /* B1：吊销复检判定 revoked 时置位，激活框顶部显示「许可已被吊销」专属通告 ——
     回执已清、info 与试用到期无从区分，verdict 是唯一可靠的传递点。 */
  const [licenseRevoked, setLicenseRevoked] = useState(false);

  /* 更新检查。状态只由用户点击推进 —— 没有任何 effect 会自动跑它，
     这是「除非你要求，应用不会联网」这条承诺的落点。 */
  const [updateState, setUpdateState] = useState<UpdateState>("idle");
  const [updateResult, setUpdateResult] = useState<UpdateResult | null>(null);
  /* 结果框的开合。只由菜单「检查更新…」打开 —— 右下角常驻入口已移除
     （fixed 定位不稳定，容易盖住底部内容，Compressor v0.1.10 实测复现）。 */
  const [updateOpen, setUpdateOpen] = useState(false);
  const updateChecking = useRef(false);

  /* 应用内确认框（规范 v2 §7：禁止原生 ask / window.confirm）。
     此前 7 处调用走的是 Tauri 的 ask()，系统弹窗不跟主题 —— 深色档下是一块
     白板（D-80 同一根因）。Promise 化让「等用户点一下」保持原有
     `if (await …)` 的调用形态，调用点不用改成回调。 */
  const [confirmReq, setConfirmReq] = useState<{
    message: string;
    saveLabel?: string;
    resolve: (choice: CloseChoice) => void;
  } | null>(null);
  const askConfirm = useCallback(
    (message: string) =>
      new Promise<boolean>((resolve) =>
        setConfirmReq({ message, resolve: (c) => resolve(c !== "cancel") }),
      ),
    []
  );
  /** 关窗专用三按钮版：其余 6 处确认框仍是「取消 / 确定」。 */
  const askSaveOrDiscard = useCallback(
    (message: string) =>
      new Promise<CloseChoice>((resolve) =>
        setConfirmReq({ message, saveLabel: t("confirm.saveAndClose"), resolve }),
      ),
    []
  );
  const settleConfirm = useCallback((choice: CloseChoice) => {
    setConfirmReq((req) => {
      req?.resolve(choice);
      return null;
    });
  }, []);
  // 三个出口各给一个稳定回调：ConfirmDialog 的 Esc 监听把它们放进依赖数组，
  // 内联箭头会让每次渲染都重装一次 keydown。
  const confirmDiscardCb = useCallback(() => settleConfirm("discard"), [settleConfirm]);
  const confirmCancelCb = useCallback(() => settleConfirm("cancel"), [settleConfirm]);
  const confirmSaveCb = useCallback(() => settleConfirm("save"), [settleConfirm]);

  /* 检查更新。**只有这里会触发联网检查** —— 右下角入口与帮助菜单共用。
     用 ref 而非 state 判重：连点两次不该发出两个请求。 */
  const runUpdateCheck = useCallback(async () => {
    if (updateChecking.current) return;
    updateChecking.current = true;
    setUpdateState("checking");
    try {
      const result = await checkForUpdates();
      setUpdateResult(result);
      setUpdateState(result.hasUpdate ? "available" : "uptodate");
      /* 顺带吊销复检：同一次点击、同一承诺（只在点击时联网）。revoked → 清回执，
         授权状态回到未激活并弹激活对话框（openLicense 内含 refreshLicense）。 */
      const verdict = await revalidateLicence();
      if (verdict === "revoked") {
        setLicenseRevoked(true);
        openLicense();
      }
    } catch {
      setUpdateState("failed");
    } finally {
      updateChecking.current = false;
    }
  }, [openLicense]);

  useEffect(() => {
    refreshLicense();
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onLicenseExpired(() => {
      setLicenseOpen(true);
      refreshLicense();
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refreshLicense]);

  const rememberPath = useCallback((path: string | null) => {
    try {
      if (path) {
        localStorage.setItem(LAST_PATH_KEY, path);
        const list: string[] = JSON.parse(
            (localStorage.getItem(RECENT_KEY) ?? localStorage.getItem(RECENT_KEY_LEGACY)) || "[]",
          );
        const next = [path, ...list.filter((p) => p !== path)].slice(0, RECENT_MAX);
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } else localStorage.removeItem(LAST_PATH_KEY);
    } catch { /* non-fatal */ }
  }, []);

  /** 关窗前「保存」：把每份改过的文档逐个写盘。
   *  返回 false = 有东西没存成（用户取消了另存 / 写盘失败），调用方必须留在窗口上。
   *  与 doSave 同一套基线更新（lastSavedRef / savedAtMap / 草稿清理），区别只是
   *  遍历全部 docs 而不是当前那份 —— 后台那几章改过没保存的，关窗时一样要救下来。 */
  const saveAllDirty = useCallback(async (): Promise<boolean> => {
    const dirty = docs.filter((d) => d.modified);
    for (const d of dirty) {
      const eol = eolRef.current.get(d.id) ?? "\n";
      const payload = applyEol(d.content, eol);
      try {
        let finalPath = d.path;
        if (!d.path) {
          // 未命名文档必须由用户选路径；取消另存等于「这次不保存」，不能关窗。
          const p = await saveFileAs(payload);
          if (!p) return false;
          finalPath = p;
        } else {
          await saveFile(d.path, payload);
        }
        lastSavedRef.current.set(d.id, d.content);
        setSavedAtMap((m) => ({ ...m, [d.id]: Date.now() }));
        invoke("clear_recovery", { path: finalPath ?? untitledKey(d.id) }).catch(() => {});
        setDocs((ds) =>
          ds.map((x) =>
            x.id === d.id
              // 写盘期间内容可能又变了：只有没变才敢标成已保存
              ? {
                  ...x,
                  path: finalPath,
                  ...(x.content === d.content ? { modified: false } : {}),
                }
              : x,
          ),
        );
      } catch (e) {
        if (isLicenseExpiredError(e)) openLicense();
        else
          showToast(
            failMessage(errorReason(e), "toast.saveFailedDetail", "toast.saveFailed"),
            "error",
          );
        return false;
      }
    }
    return true;
  }, [docs, showToast, openLicense]);

  // ── Close-guard with Rust ────────────────────────────────────────
  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      const fn = await getCurrentWindow().listen<null>("app-close-requested", async () => {
        invoke("close_ack").catch(() => {});
        const dirty = docs.filter((d) => d.modified);
        if (dirty.length > 0) {
          const choice = await askSaveOrDiscard(
            dirty.length === 1
              ? t("confirm.unsavedClose")
              : t("confirm.unsavedCloseMany", { n: dirty.length }),
          );
          if (choice === "cancel") return;
          // 保存失败或用户取消了另存：留在窗口上，绝不带着未保存内容退出去。
          if (choice === "save" && !(await saveAllDirty())) return;
        }
        try { await invoke("force_close"); } catch { /* window gone */ }
      });
      if (disposed) { fn(); return; }
      unlisten = fn;
      await invoke("mark_ready").catch(() => {});
    })();
    return () => { disposed = true; unlisten?.(); };
  }, [docs, askSaveOrDiscard, saveAllDirty]);

  // ── Recovery on launch ───────────────────────────────────────────
  useEffect(() => {
    if (!isTauri) return;
    let cancelled = false;
    (async () => {
      let launchedWith = "";
      try { launchedWith = (await invoke<string | null>("initial_file")) || ""; } catch { /* none */ }

      let restored: MarkdownDocument | null = null;
      for (const raw of launchedWith ? [launchedWith] : []) {
        if (!raw) continue;
        try {
          if (await exists(raw)) {
            const { content, eol } = normalizeEol(await readTextFile(raw));
            if (!cancelled) { restored = { id: newDocId(), path: raw, content, modified: false }; eolRef.current.set(restored.id, eol); }
            break;
          }
        } catch { /* try next */ }
      }

      try {
        const entries = await invoke<Array<{ path: string; content: string; modified_ms: number }>>("list_recovery");
        const namedDrafts = entries.filter((e) => !e.path.startsWith(UNTITLED_PREFIX));
        const untitledDrafts = entries
          .filter((e) => e.path.startsWith(UNTITLED_PREFIX))
          .sort((a, b) => b.modified_ms - a.modified_ms);
        const draft = restored
          ? entries.find((e) => e.path === restored!.path)
          : untitledDrafts[0] ?? namedDrafts[0];
        if (draft && !cancelled) {
          const untitled = draft.path.startsWith(UNTITLED_PREFIX);
          if (!untitled && restored && restored.path === draft.path && restored.content === draft.content) {
            await invoke("clear_recovery", { path: draft.path }).catch(() => {});
          } else {
            let message = t(untitled ? "confirm.recoverUntitled" : "confirm.recover");
            if (!untitled && !restored) {
              const name = draft.path.replace(/^.*[\\/]/, "");
              let stale = false;
              try { const info = await stat(draft.path); stale = (info.mtime ? info.mtime.getTime() : 0) > draft.modified_ms; } catch { /* not found */ }
              message = t(stale ? "confirm.recoverNamedOlder" : "confirm.recoverNamedNewer", { name });
            }
            if (await askConfirm(message)) {
              if (!cancelled) restored = { id: newDocId(), path: untitled ? null : draft.path, content: draft.content, modified: true };
            } else {
              await invoke("clear_recovery", { path: draft.path }).catch(() => {});
            }
          }
        }
      } catch { /* best-effort */ }

      if (!cancelled && restored) {
        setDocs([restored]);
        setActiveId(restored.id);
        lastPathRef.current = restored.path;
        if (restored.path) rememberPath(restored.path);
      }
    })();
    return () => { cancelled = true; };
  }, [rememberPath, askConfirm]);

  const openContent = useCallback((content: string, path: string | null, eol: Eol, modified?: boolean) => {
    lastPathRef.current = path;
    setDocs((prev) => {
      // A named file reuses its tab if one is already open; untitled content
      // (imports, drops) always lands in a fresh document.
      const existing = path ? prev.find((d) => d.path === path) : undefined;
      if (existing) {
        eolRef.current.set(existing.id, eol);
        lastSavedRef.current.set(existing.id, content);
        setActiveId(existing.id);
        return prev.map((d) => (d.id === existing.id ? { ...d, content, modified: modified ?? false } : d));
      }
      const doc: MarkdownDocument = { id: newDocId(), path, content, modified: modified ?? false };
      eolRef.current.set(doc.id, eol);
      lastSavedRef.current.set(doc.id, content);
      setActiveId(doc.id);
      return [...prev, doc];
    });
    if (path) rememberPath(path);
  }, [rememberPath]);

  // ── Importer / Open a document ───────────────────────────────────
  // 打开文件与拖入/导入同语义：进标签页，同名文件聚焦既有标签，
  // 绝不整组替换、更不会连带丢掉别的未保存标签（W-P1-01）。
  const doOpen = useCallback(async () => {
    const r = await openFile();
    if (!r) return;
    if (r.path.toLowerCase().endsWith(".docx")) {
      try {
        const md = await invoke<string>("import_docx", { path: r.path });
        openContent(md, null, "\n", true);
        showToast(t("toast.docxImported"), "success");
      } catch (e) {
        showToast(failMessage(errorReason(e), "toast.cannotOpenFileDetail", "toast.cannotOpenFile"), "error");
      }
      return;
    }
    openContent(r.content, r.path, r.eol);
    showToast(t("toast.fileOpened"), "success");
  }, [openContent, showToast]);

  // ── Save ─────────────────────────────────────────────────────────
  /** 保存当前文档。返回落盘后的路径（未命名文档会先弹「另存为」），
   *  取消或失败返回 null —— 「共享」要靠这个返回值判断该不该继续（见 shareCurrent）。 */
  const doSave = useCallback(async (): Promise<string | null> => {
    const { path, content } = activeDoc;
    const id = activeDoc.id;
    const eol = eolRef.current.get(id) ?? "\n";
    const payload = applyEol(content, eol);
    try {
      let finalPath = path;
      if (!path) {
        const p = await saveFileAs(payload);
        if (!p) return null;
        finalPath = p;
        setActiveDoc((d) => ({ ...d, path: p, modified: false }));
        rememberPath(p);
        // P0-4：首次另存为后清掉未命名草稿恢复项，否则第二天会“复活”
        invoke("clear_recovery", { path: untitledKey(id) }).catch(() => {});
      } else {
        await saveFile(path, payload);
        setActiveDoc((d) => (d.content === content ? { ...d, modified: false } : d));
      }
      lastSavedRef.current.set(id, content);
      setSavedAtMap((m) => ({ ...m, [id]: Date.now() }));
      invoke("clear_recovery", { path: finalPath ?? untitledKey(id) }).catch(() => {});
      showToast(t("toast.saved"), "success");
      return finalPath ?? null;
    } catch (e) {
      // 事件链已弹对话框（license-expired）；这里兜错误串，防事件丢失时只剩裸失败。
      if (isLicenseExpiredError(e)) openLicense();
      else showToast(failMessage(errorReason(e), "toast.saveFailedDetail", "toast.saveFailed"), "error");
      return null;
    }
  }, [activeDoc, showToast, rememberPath, openLicense]);

  const doSaveAs = useCallback(async () => {
    const { content, path } = activeDoc;
    const id = activeDoc.id;
    const eol = eolRef.current.get(id) ?? "\n";
    try {
      const p = await saveFileAs(applyEol(content, eol), path ? baseName(path) : undefined);
      if (p) {
        setActiveDoc((d) => ({ ...d, path: p, modified: false }));
        lastSavedRef.current.set(id, content);
        setSavedAtMap((m) => ({ ...m, [id]: Date.now() }));
        rememberPath(p);
        invoke("clear_recovery", { path: untitledKey(id) }).catch(() => {});
        showToast(t("toast.savedAs"), "success");
      }
    } catch (e) {
      if (isLicenseExpiredError(e)) openLicense();
      else showToast(failMessage(errorReason(e), "toast.saveFailedDetail", "toast.saveFailed"), "error");
    }
  }, [activeDoc, showToast, rememberPath, openLicense]);

  /**
   * 共享当前文档。共享的是**磁盘上那一份** —— 未命名或未保存就先落盘，否则
   * 用户会把旧版本发出去而毫无察觉。保存被取消/失败就不共享：宁可不发，
   * 不发错的。
   */
  const shareCurrent = useCallback(async () => {
    const path = !activeDoc.path || activeDoc.modified ? await doSave() : activeDoc.path;
    if (!path) return;
    const result = await sharePath(path);
    if (result.status === "failed") showToast(result.error ?? t("share.failed"), "error");
  }, [activeDoc.path, activeDoc.modified, doSave, showToast, t]);

  // ── Export ───────────────────────────────────────────────────────
  // Export PDF: switch to preview (browser print) and invoke native print.
  // The "Save as PDF" target is chosen by the user inside the print dialog.
  const doExportPdf = useCallback(async () => {
    if (viewMode !== "preview") setViewMode("preview");
    // give React a tick to paint preview, then open print dialog
    requestAnimationFrame(() => {
      // 打印失败（print_doc 起不来/被系统拒绝）至少要给个提示，不再静默吞错。
      // 此前复用 saveFailed，用户看到「保存失败：无法写入文件」——他刚点的是打印，
      // 会去找保存按钮。改用自己的键，并带出真实原因。
      // 被授权闸门拦下则弹激活对话框，不算打印失败。
      invoke("print_doc").catch((e) => {
        if (isLicenseExpiredError(e)) openLicense();
        else showToast(failMessage(errorReason(e), "toast.printFailedDetail", "toast.printFailed"), "error");
      });
    });
  }, [viewMode, showToast, openLicense]);

  // ── Paste image ─────────────────────────────────────────────────
  // Editor reports paste event up; App owns the doc path + Rust invoke.
  // Writes <ts>.<ext> into <docname>-assets/ next to the .md, then inserts
  // ![<name>](<relPath>) at the current cursor via shared __cmView.
  const onPasteImage = useCallback(
    async (mime: string, b64: string) => {
      const path = activeDoc.path;
      if (!path) {
        showToast(t("toast.saveFirstForImage"), "error");
        return;
      }
      const ext = mime.includes("png")
        ? "png"
        : mime.includes("gif")
          ? "gif"
          : mime.includes("webp")
            ? "webp"
            : "jpg";
      const base = path.replace(/\.[^.]+$/, "");
      const parentPath = base + "-assets";
      const name = `img-${Date.now()}.${ext}`;
      const absPath = `${parentPath}/${name}`;
      try {
        await invoke("save_paste_image", { path: absPath, data: b64 });
        const stem = base.split(/[\\]/).pop() ?? "assets";
        const relPath = `${stem}-assets/${name}`;
        const md = `![${name}](${relPath})`;
        const cm = (window as unknown as {
          __cmView?: {
            state: { selection: { main: { head: number } } };
            dispatch: (t: unknown) => void;
          };
        }).__cmView;
        if (cm) cm.dispatch({ changes: { from: cm.state.selection.main.head, insert: md } });
        showToast(t("toast.pastedImage"), "success");
      } catch (e) {
        // 图片落盘被闸门拦下：弹激活对话框；返回 null 交回编辑器走内联 base64 兜底
        // （不写盘的内容允许留在文档里，但保存会被拦）。
        if (isLicenseExpiredError(e)) openLicense();
        else showToast(failMessage(errorReason(e), "toast.imageFailedDetail", "toast.imageFailed"), "error");
      }
    },
    [activeDoc.path, showToast, openLicense],
  );

  // New doc
  const doNew = useCallback(() => {
    const newDoc: MarkdownDocument = { id: newDocId(), path: null, content: "", modified: false };
    setDocs((prev) => [...prev, newDoc]);
    setActiveId(newDoc.id);
    showToast(t("toast.newDoc"), "success");
  }, [showToast]);

  // ── Close a doc ──────────────────────────────────────────────────
  const closeDoc = useCallback(async (id: string) => {
    const doc = docs.find((d) => d.id === id);
    if (!doc) return;
    if (doc.modified) {
      if (!(await askConfirm(t("confirm.discard")))) return;
    }
    setDocs((prev) => {
      const remaining = prev.filter((d) => d.id !== id);
      if (remaining.length === 0) {
        // Never leave zero documents — replace with a fresh untitled one.
        const untitled: MarkdownDocument = { id: newDocId(), path: null, content: "", modified: false };
        setActiveId(untitled.id);
        return [untitled];
      }
      return remaining;
    });
    // If closing the active doc, switch to the first remaining one.
    if (activeId === id) {
      const next = docs.find((d) => d.id !== id);
      if (next) setActiveId(next.id);
    }
  }, [docs, activeId, askConfirm]);

  const switchDoc = useCallback((id: string) => { setActiveId(id); }, []);

  /* 查找替换依赖 CodeMirror 面板；不在源码视图时先切回去，否则 ⌘F / 菜单 / 工具栏
     三条入口都会被渲染门（cmReady && findReplaceOpen && viewMode === "source"）
     静默吞掉。三条路径共用这一个回调，行为保持一致（对齐原工具栏按钮写法）。 */
  /* 三态下查找替换**不再强制切视图**：富文本视图有自己的一份
     （RichTextFindReplace），两边的实现不同但体验一致 ——
     统一后行为在三个视图里都成立，不必为了按 Cmd+F 而跳走。
     早先这里写死 setViewMode("source")，那是在只有两个视图时的合理选择，
     加了富文本后它就变成了「按查找会离开我正在写的视图」。 */
  const toggleFindReplace = useCallback(() => {
    if (viewMode === "preview") setViewMode("rich");
    setFindReplaceOpen((v) => !v);
  }, [viewMode]);

  // ── Menu ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!isTauri) return;
    invoke("build_menu", { lang }).catch(() => {});
  }, [lang]);

  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    getCurrentWindow()
      .listen<string>("menu-action", (e) => {
        switch (e.payload) {
          case "new": doNew(); break;
          case "open": doOpen(); break;
          case "save": doSave(); break;
          case "save-as": doSaveAs(); break;
          case "export-pdf": doExportPdf(); break;
          case "find": toggleFindReplace(); break;
          case "toggle-sidebar": setSidebar((v) => !v); break;
          case "toggle-theme": cycleTheme(); break;
          case "to-traditional": void convertVariant("s2t"); break;
          case "to-simplified": void convertVariant("t2s"); break;
          case "license": openLicense(); break;
          case "check-updates": setUpdateOpen(true); void runUpdateCheck(); break;
          case "website":
            void invoke("open_url", { url: "https://rocktier.com/" }).catch(() => {});
            break;
          case "feedback":
            // 此前菜单项被创建但前端无分支 → 点了完全无反应（家族审查发现）。
            void invoke("open_url", { url: "mailto:hello@rocktier.com?subject=Rocktier%20Write%20Feedback" }).catch(() => {});
            break;
        }
      })
      .then((fn) => { if (disposed) fn(); else unlisten = fn; });
    return () => { disposed = true; unlisten?.(); };
  }, [doNew, doOpen, doSave, doSaveAs, toggleFindReplace, openLicense, runUpdateCheck, convertVariant]);

  const shortcuts = useMemo(() => ({
    onSave: doSave, onSaveAs: doSaveAs, onNew: doNew, onOpen: doOpen,
    onToggleSidebar: () => setSidebar((v) => !v),
    onFindReplace: toggleFindReplace,
    onExportPdf: doExportPdf,
  }), [doSave, doSaveAs, doNew, doOpen, doExportPdf, toggleFindReplace]);
  useKeyboardShortcuts(shortcuts);

  // ── Open file externally (drop / drag / argv) ────────────────────
    // Save As, with the format chosen in the same dialog. Markdown and Word are
    // both written to the chosen path. PDF is deliberately not an option here:
    // it comes out of the system print pipeline, so asking for a path first
    // would only make the user choose a destination twice.
    const doSaveAsWithFormat = useCallback(async () => {
      const { content, path } = activeDoc;
      const id = activeDoc.id;
      const eol = eolRef.current.get(id) ?? "\n";
      try {
        const { save: dialogSave } = await import("@tauri-apps/plugin-dialog");
        const p = await dialogSave({
          filters: [
            { name: "Markdown", extensions: ["md"] },
            { name: "Word document", extensions: ["docx"] },
          ],
          defaultPath: path ? path : `${t("doc.untitled")}.md`,
        });
        if (!p) return;
        if (p.toLowerCase().endsWith(".docx")) {
          await invoke("export_docx", { markdown: content, outputPath: p });
          showToast(t("toast.docxExported"), "success");
          return;
        }
        await saveFileAs(applyEol(content, eol), p);
        // P0-4 收尾：与 doSave 对齐——对话框停留期间内容可能又变了，modified 只在
        // content 仍与落盘一致时才清（照抄 doSave 命名分支的写法）；路径始终要跟上
        // 新落盘位置。未命名草稿的恢复项也一并清掉，否则次日会“复活”。
        setActiveDoc((d) => ({ ...d, path: p, modified: d.content === content ? false : d.modified }));
        lastSavedRef.current.set(id, content);
        setSavedAtMap((m) => ({ ...m, [id]: Date.now() }));
        rememberPath(p);
        invoke("clear_recovery", { path: untitledKey(id) }).catch(() => {});
        showToast(t("toast.savedAs"), "success");
      } catch (e) {
        if (isLicenseExpiredError(e)) openLicense();
        else showToast(failMessage(errorReason(e), "toast.saveFailedDetail", "toast.saveFailed"), "error");
      }
    }, [activeDoc, showToast, rememberPath, openLicense]);

  const openPath = useCallback(async (filePath: string): Promise<boolean> => {
    const ext = filePath.split(".").pop()?.toLowerCase();
    if (!ext || (!MARKDOWN_EXTS.includes(ext) && !DOCX_EXTS.includes(ext))) {
      showToast(t("toast.unsupportedType"), "error"); return false;
    }
    const hasUnsaved = docs.some((d) => d.modified);
    if (hasUnsaved) { if (!(await askConfirm(t("confirm.discard")))) return false; }
    try {
      if (DOCX_EXTS.includes(ext)) {
        const md = await invoke<string>("import_docx", { path: filePath });
        openContent(md, null, "\n", true);
        showToast(t("toast.docxImported"), "success"); return true;
      }
      // 「不存在」与「读不出来」是两回事：前者用户要去找文件，后者多半是权限或
      // 编码问题。此前两者共用一句「无法打开文件」，用户不知道该重试还是该找文件。
      if (!(await exists(filePath))) { showToast(t("toast.fileMissing"), "error"); return false; }
      const { content, eol } = normalizeEol(await readTextFile(filePath));
      openContent(content, filePath, eol);
      showToast(t("toast.fileOpened"), "success"); return true;
    } catch (e) {
      showToast(failMessage(errorReason(e), "toast.cannotReadFileDetail", "toast.cannotReadFile"), "error");
      return false;
    }
  }, [docs, showToast, openContent, askConfirm]);

  const onDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (!file) return;
    const ext = file.name.split(".").pop()?.toLowerCase();
    if (!ext || (!MARKDOWN_EXTS.includes(ext) && !DOCX_EXTS.includes(ext))) { showToast(t("toast.unsupportedType"), "error"); return; }
    const hasUnsaved = docs.some((d) => d.modified);
    if (hasUnsaved) if (!(await askConfirm(t("confirm.discard")))) return;
    try {
      if (DOCX_EXTS.includes(ext)) {
        // 拖放拿到的 File 没有磁盘路径（与 openPath 的路径入参不同），把字节交给
        // 与导入按钮/openPath 同一个 docx→markdown 导入器（lib.rs import_docx_data）；
        // 成功/失败提示与其保持一致（docxImported / cannotReadFile）。
        const data = Array.from(new Uint8Array(await file.arrayBuffer()));
        const md = await invoke<string>("import_docx_data", { data });
        openContent(md, null, "\n", true);
        showToast(t("toast.docxImported"), "success");
        return;
      }
      const { content, eol } = normalizeEol(await file.text());
      openContent(content, null, eol);
      showToast(t("toast.fileOpened"), "success");
    } catch (e) {
      showToast(failMessage(errorReason(e), "toast.cannotReadFileDetail", "toast.cannotReadFile"), "error");
    }
  }, [docs, showToast, openContent, askConfirm]);

  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    getCurrentWindow().onDragDropEvent(async (event) => {
      const payload = (event as { payload?: { type?: string; paths?: string[] } }).payload;
      if (payload?.type !== "drop") return;
      const path = payload.paths?.[0];
      if (!path || disposed) return;
      await openPath(path);
    }).then((fn) => { if (disposed) fn(); else unlisten = fn; });
    return () => { disposed = true; unlisten?.(); };
  }, [openPath]);

  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    getCurrentWindow().listen<string>("open-file", async (event) => {
      const path = event.payload;
      if (!path || path === activeDoc.path) return;
      await openPath(path);
    }).then((fn) => { if (disposed) fn(); else unlisten = fn; });
    return () => { disposed = true; unlisten?.(); };
  }, [openPath, activeDoc.path]);

  // ── Auto-save draft (active doc only) ────────────────────────────
  const activeIdRef = useRef(activeId);
  const activeContentRef = useRef(activeDoc.content);
  const activePathRef = useRef(activeDoc.path);
  useEffect(() => { activeIdRef.current = activeId; }, [activeId]);
  useEffect(() => { activeContentRef.current = activeDoc.content; }, [activeDoc.content]);
  useEffect(() => { activePathRef.current = activeDoc.path; }, [activeDoc.path]);

  useEffect(() => {
    if (!isTauri) return;
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    if (!activeDoc.modified) return;
    autoSaveTimerRef.current = setTimeout(() => {
      const path = activePathRef.current ?? untitledKey(activeIdRef.current);
      invoke("save_recovery", { path, content: activeContentRef.current })
        .then(() => setDraftAt(Date.now()))
        .catch(() => {});
    }, 5000);
    return () => { if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current); };
  }, [activeDoc.content, activeDoc.path, activeDoc.modified]);

  // ── Flush draft on tab switch (P0-2) ──────────────────────────────
  // 切走标签时立即把上一个文档的草稿落盘，避免 5s 防抖窗口内的输入在崩溃时丢失
  const docsRef = useRef(docs);
  useEffect(() => { docsRef.current = docs; }, [docs]);
  const prevActiveIdRef = useRef(activeId);
  useEffect(() => {
    const prev = prevActiveIdRef.current;
    if (prev !== activeId) {
      const doc = docsRef.current.find((d) => d.id === prev);
      if (doc && doc.modified) {
        invoke("save_recovery", { path: doc.path ?? untitledKey(doc.id), content: doc.content }).catch(() => {});
      }
      prevActiveIdRef.current = activeId;
    }
  }, [activeId]);

  // ── External change detection ────────────────────────────────────
  const checkExternalChange = useCallback(async () => {
    // 打字间隙避让：最近 4 秒还在击键就不比对/不弹框（W-P1-04，每 3 秒整文件
    // 重读并可能弹模态曾把用户从输入中拽走）。
    if (Date.now() - lastTypeRef.current < 4000) return;
    if (checkingRef.current) return;
    const path = activeDoc.path;
    if (!path || !isTauri) return;
    checkingRef.current = true;
    try {
      if (!(await exists(path))) return;
      const { content: diskContent } = normalizeEol(await readTextFile(path));
      const id = activeDoc.id;
      if (lastPathRef.current !== path) { lastPathRef.current = path; lastSavedRef.current.set(id, diskContent); return; }
      if (diskContent === (lastSavedRef.current.get(id) ?? "")) return;
      if (diskContent === activeDoc.content) { lastSavedRef.current.set(id, diskContent); return; }
      const choice = await askConfirm(t("confirm.externalChange"));
      if (choice) {
        const { eol } = normalizeEol(await readTextFile(path));
        eolRef.current.set(id, eol);
        setActiveDoc((d) => ({ ...d, path, content: diskContent, modified: false }));
        lastSavedRef.current.set(id, diskContent);
        lastPathRef.current = path;
        showToast(t("toast.reloaded"), "success");
      } else { lastSavedRef.current.set(id, diskContent); }
    } catch { /* ignore */ } finally { checkingRef.current = false; }
  }, [activeDoc, showToast, askConfirm]);

  useEffect(() => {
    if (!isTauri) return;
    const id = setInterval(checkExternalChange, 3000);
    return () => clearInterval(id);
  }, [checkExternalChange]);

  // ── CM cursor tracking ───────────────────────────────────────────
  const onCursorMove = useCallback((line: number) => setCursorLine(line), []);

  // ── Render ───────────────────────────────────────────────────────
  const tabDocs: TabDoc[] = docs.map((d) => ({
    id: d.id,
    path: d.path,
    name: d.path ? baseName(d.path) : t("doc.untitled"),
    modified: d.modified,
  }));

  const cycleFocus = useCallback(() => {
    setFocusMode((m) => m === "off" ? "paragraph" : m === "paragraph" ? "sentence" : "off");
  }, []);

  const sessionMinutes = Math.max(1, Math.round((Date.now() - sessionStart) / 60000));

  /* ── 2026-10-30 家族统一外壳（06-write 设计稿）─────────────────────
     goalbar / desk-meta 的全部数字都来自真实状态：字数是 countWords 的结果，
     目标是用户自己设的 wordGoal —— 没有目标就不渲染进度线，绝不编造百分比。 */
  const goalPct = wordGoal > 0 ? Math.min(100, Math.round((stats.words / wordGoal) * 100)) : 0;
  const goalLeft = wordGoal > 0 ? Math.max(0, wordGoal - stats.words) : 0;
  const docName = activeDoc.path ? baseName(activeDoc.path) : t("doc.untitled");

  useEffect(() => {
    // 未保存时补 •（Dock / 任务栏里看不出哪一章还没存）。Tauri 不会把
    // document.title 同步到窗口标题栏，桌面端再显式设一次。
    const title = activeDoc.path
      ? `${baseName(activeDoc.path)}${activeDoc.modified ? " •" : ""} — Rocktier Write`
      : "Rocktier Write";
    document.title = title;
    if (isTauri) {
      void getCurrentWindow()
        .setTitle(title)
        .catch(() => {});
    }
  }, [activeDoc.path, activeDoc.modified]);

  const hasFrontmatter = useMemo(
    () => extractFrontmatter(activeDoc.content).frontmatter !== null,
    [activeDoc.content],
  );

  const onOpenRecent = useCallback((filePath: string) => {
    void openPath(filePath);
    refreshRecent();
  }, [openPath, refreshRecent]);

  const onClearRecent = useCallback(() => {
    try { localStorage.removeItem(RECENT_KEY); } catch { /* */ }
    setRecentItems([]);
  }, []);

  /* 命令面板（⌘K）的命令清单。与菜单动作分发同一批函数 —— 面板里「导出 PDF」
     与菜单里那条走的是同一个 doExportPdf。最近文件用完整路径作 keywords。 */
  const paletteCommands = useMemo<PaletteCommand[]>(() => {
    const fileGroup = t("cmdk.groupFile");
    const editGroup = t("cmdk.groupEdit");
    const viewGroup = t("cmdk.groupView");
    const appGroup = t("cmdk.groupApp");
    const items: PaletteCommand[] = [
      { id: "new", title: t("toolbar.new"), hint: "⌘N", group: fileGroup, keywords: ["new"], run: doNew },
      { id: "open", title: t("toolbar.open"), hint: "⌘O", group: fileGroup, keywords: ["open", "docx"], run: doOpen },
      { id: "save", title: t("toolbar.save"), hint: "⌘S", group: fileGroup, keywords: ["save"], run: doSave },
      { id: "save-as", title: t("toolbar.saveAs"), hint: "⌘⇧S", group: fileGroup, keywords: ["save", "as"], run: doSaveAs },
      { id: "export-pdf", title: t("menu.exportPdf"), group: fileGroup, keywords: ["export", "pdf"], run: doExportPdf },
      { id: "find", title: t("toolbar.find"), hint: "⌘F", group: editGroup, keywords: ["find", "replace"], run: toggleFindReplace },
      { id: "to-traditional", title: t("cmdk.toTraditional"), group: editGroup, keywords: ["traditional", "繁体", "s2t"], run: () => void convertVariant("s2t") },
      { id: "to-simplified", title: t("cmdk.toSimplified"), group: editGroup, keywords: ["simplified", "简体", "t2s"], run: () => void convertVariant("t2s") },
      { id: "sidebar", title: t("toolbar.toggleSidebar"), group: viewGroup, keywords: ["sidebar", "chapters"], run: () => setSidebar((v) => !v) },
      { id: "theme", title: t("toolbar.theme"), group: viewGroup, keywords: ["theme", "dark", "light"], run: cycleTheme },
      { id: "focus", title: t("toolbar.focusCycle"), group: viewGroup, keywords: ["focus"], run: cycleFocus },
      { id: "typewriter", title: t("toolbar.typewriterCycle"), group: viewGroup, keywords: ["typewriter", "scroll"], run: () => setTypewriter((v) => !v) },
    ];
    if (HAS_SHARE_SHEET) {
      items.push({
        id: "share",
        title: t("cmdk.share"),
        group: fileGroup,
        keywords: ["share", "airdrop", "send"],
        run: () => void shareCurrent(),
      });
    }
    /* 语言命令只列「切过去」那一条。 */
    items.push(
      lang === "zh"
        ? { id: "lang-en", title: t("cmdk.langToEn"), group: appGroup, keywords: ["language", "english"], run: () => setUiLang("en") }
        : { id: "lang-zh", title: t("cmdk.langToZh"), group: appGroup, keywords: ["language", "chinese"], run: () => setUiLang("zh") },
    );
    items.push(
      { id: "license", title: t("license.title"), group: appGroup, keywords: ["license", "activate"], run: openLicense },
      { id: "check-updates", title: t("update.check"), group: appGroup, keywords: ["update", "version"], run: () => { setUpdateOpen(true); void runUpdateCheck(); } },
    );
    for (const path of recentItems) {
      items.push({
        id: `recent:${path}`,
        title: t("cmdk.openRecent", { name: baseName(path) }),
        group: t("cmdk.groupRecent"),
        keywords: [path],
        run: () => onOpenRecent(path),
      });
    }
    return items;
  }, [
    lang, recentItems, doNew, doOpen, doSave, doSaveAs, doExportPdf, toggleFindReplace,
    convertVariant, cycleTheme, cycleFocus, openLicense, runUpdateCheck, onOpenRecent,
    shareCurrent,
  ]);

  return (
    <div className="app-shell">
      <Toolbar
        words={stats.words}
        onNew={doNew}
        onOpen={doOpen}
        onSave={doSave}
        onSaveAsWithFormat={doSaveAsWithFormat}
        modified={activeDoc.modified}
        docName={docName}
        themeMode={themeMode}
        onToggleTheme={cycleTheme}
        onFindReplace={toggleFindReplace}
        focusMode={focusMode}
        onCycleFocus={cycleFocus}
        typewriter={typewriter}
        onToggleTypewriter={() => setTypewriter((v) => !v)}
        wordGoal={wordGoal}
        onSetWordGoal={setWordGoal}
        hasFrontmatter={hasFrontmatter}
        frontmatterOpen={fmOpen}
        onToggleInfo={() => setFmOpen((v) => !v)}
        onImportDocx={doOpen}
        onExportPdf={doExportPdf}
        recentItems={recentItems}
        onOpenRecent={onOpenRecent}
        onClearRecent={onClearRecent}
      />
      <TabBar
        tabs={tabDocs}
        activeId={activeId}
        onSelect={switchDoc}
        onClose={closeDoc}
        onNew={doNew}
      />
      {/* 家族签名：顶栏之下的一条 2px 进度细线，红点坐在当前进度处。
          只在用户设了字数目标时出现 —— 没有目标就没有百分比可说。 */}
      {wordGoal > 0 && (
        <div
          className="goalbar"
          role="img"
          aria-label={t("goalbar.aria", { pct: goalPct, n: stats.words, goal: wordGoal })}
        >
          <i className="fill" style={{ width: `${goalPct}%` }} />
          <span className="goalbar-head" style={{ left: `${Math.min(96, Math.max(4, goalPct))}%` }}>
            <span className="dot-live" aria-hidden="true" />
            <b>{goalPct}%</b>
          </span>
        </div>
      )}
      <div className="app-body" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        <aside className={`sidebar ${sidebar ? "open" : "closed"}`}>
        {fmOpen && (
          <FrontmatterPanel
            content={activeDoc.content}
            onContentChange={(c) => {
              setActiveDoc((d) => ({ ...d, content: c, modified: true }));
            }}
          />
        )}
        <ChapterTree
          headings={headings}
          currentLine={cursorLine}
          visible={sidebar}
          content={activeDoc.content}
          chapterGoals={chapterGoals.get(activeId) ?? {}}
          onSetChapterGoal={(line, goal) => {
            setChapterGoals((prev) => {
              const m = new Map(prev);
              const cur = { ...(m.get(activeId) ?? {}) };
              cur[line] = goal;
              m.set(activeId, cur);
              return m;
            });
          }}
          onJumpTo={(line) => {
            const jump = () => {
              const cm = (window as unknown as { __cmView?: unknown }).__cmView as
                | { state: { doc: { line: (n: number) => { from: number } } }; dispatch: (spec: unknown) => void }
                | undefined;
              if (!cm) return;
              // Use CM to position cursor
              const pos = cm.state.doc.line(line).from;
              cm.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
            };
            // 必须切到源码视图：跳转依赖 CodeMirror 的 dispatch 与真实行号，
            // 富文本视图（Tiptap）没有这套 API，强行跳会静默无反应。
            if (viewMode !== "source") {
              // The editor surface is display:none while previewing; CM can't
              // scroll it. Switch back first, then jump after layout settles.
              // rAF alone is not enough: it is suspended for occluded/minimized
              // windows, which would silently drop the jump. Timer fallback,
              // first one to run wins via `done`.
              setViewMode("source");
              let done = false;
              const run = () => {
                if (done) return;
                done = true;
                jump();
              };
              requestAnimationFrame(() => requestAnimationFrame(run));
              setTimeout(run, 60);
              return;
            }
            jump();
          }}
        />
        {/* 全稿统计按设计稿的 tree-foot 放在侧栏底部：大数字 + 一句人话。 */}
        <WorkspaceStats
          docCount={docs.length}
          totalWords={totalWords}
          totalGoal={wordGoal}
          completedDocs={completedDocs}
          goalDocs={wordGoal > 0 ? docs.length : 0}
        />
        </aside>
        <main className="editor-container">
          {/* 稿纸区顶条（设计稿 .deskbar）：视图三态开关 + 当前文档的字数目标进度。
              三个视图共用同一份内容的同一开关，不再在源码/预览态漂在容器左上。 */}
          <div className="deskbar">
            <ViewSwitch viewMode={viewMode} onChange={setViewMode} />
            <button
              className="tbar-btn labeled"
              onClick={() => void openCompare()}
              title={t("compare.title")}
              aria-label={t("compare.title")}
            >
              <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
                <rect x="1.5" y="2.5" width="5" height="10" rx="1" />
                <rect x="8.5" y="2.5" width="5" height="10" rx="1" />
                <path d="M3 5h2M3 7.5h2M10 5h2M10 7.5h2M10 10h2" strokeLinecap="round" />
              </svg>
              <span className="tbar-label">{t("compare.short")}</span>
            </button>
            <div className="deskbar-spacer" />
            {wordGoal > 0 && (
              <span className="desk-meta">
                {t("desk.meta", { n: stats.words, goal: wordGoal, rest: goalLeft })}
              </span>
            )}
          </div>
          {/* 侧栏折叠箭头：行业通用做法——住在目录区与正文区的交界，
              悬停/键盘聚焦才显形；点它折叠/展开。工具栏左上角不再放折叠键，
              品牌位（favicon+全名+红点）保持最高优先级。 */}
          <button
            className={`sidebar-edge ${sidebar ? "open" : ""}`}
            onClick={() => setSidebar((v) => !v)}
            title={t("toolbar.toggleSidebar")}
            aria-label={t("toolbar.toggleSidebar")}
            aria-expanded={sidebar}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="6.5,1.5 3,5 6.5,8.5" />
            </svg>
          </button>
          {/* 视图开关已上移到 .deskbar（三个视图共用）；查找替换按视图分流：源码视图用 CodeMirror 那份（挂在 .editor-pane-wrap
              内部、靠 window.__cmView 定位选区），富文本视图用 RichTextFindReplace
              （挂在 Provider 内部、靠 Context 取 editor 实例）。 */}
          {cmReady && findReplaceOpen && viewMode === "source" && (
            <div className="editor-pane-wrap">
              <FindReplace onClose={() => setFindReplaceOpen(false)} />
            </div>
          )}

          {/* 三个视图都挂载、用 CSS 显隐而不是条件渲染：切换时不重新挂载编辑器，
              撤销栈与滚动位置得以保留 —— 条件渲染每次切换都会把编辑器重建，
              用户切回来发现 Ctrl+Z 没了。（预览没有这个问题，条件渲染即可。） */}
          <div className={`editor-pane-wrap ${viewMode !== "source" ? "hidden" : ""}`}>
            <Editor
              content={activeDoc.content}
              onChange={(content) => {
                lastTypeRef.current = Date.now(); // 击节拍：外改轮询据此避让（W-P1-04）
                setActiveDoc((d) => ({ ...d, content, modified: true }));
              }}
              onEditorReady={() => setCmReady(true)}
              onCursorMove={onCursorMove}
              onPasteImage={onPasteImage}
              focusMode={focusMode}
              typewriter={typewriter}
              cursorLine={cursorLine}
              placeholder={t("editor.placeholder")}
            />
          </div>

          <div className={`rich-pane-wrap ${viewMode !== "rich" ? "hidden" : ""}`}>
            <RichTextEditor
              content={activeDoc.content}
              onChange={(content) => {
                lastTypeRef.current = Date.now();
                setActiveDoc((d) => ({ ...d, content, modified: true }));
              }}
              onPasteImage={onPasteImage}
              onCursorMove={onCursorMove}
              placeholder={t("editor.placeholder")}
              findOpen={findReplaceOpen}
              onFindClose={() => setFindReplaceOpen(false)}
            />
          </div>

          {viewMode === "preview" && (
            <div className="preview-pane-wrap">
              <Preview content={activeDoc.content} filePath={activeDoc.path ?? undefined} />
            </div>
          )}
        </main>
      </div>
      <StatusBar
        words={stats.words}
        chars={stats.chars}
        sessionMinutes={sessionMinutes}
        currentChapter={currentChapter}
        focusMode={focusMode}
        onCycleFocus={cycleFocus}
        wordGoal={wordGoal}
        savedAt={savedAtMap[activeDoc.id] ?? null}
        draftAt={draftAt}
        modified={activeDoc.modified}
        license={license}
        onLicenseClick={openLicense}
      />
      {/* 更新检查：入口在帮助菜单「检查更新…」，结果弹 UpdateDialog。
          右下角常驻悬浮入口已移除（fixed 定位不稳定，容易盖住底部内容）。 */}
      {updateOpen && (
        <UpdateDialog
          state={updateState}
          result={updateResult}
          currentVersion={APP_VERSION}
          onClose={() => setUpdateOpen(false)}
        />
      )}
      {licenseOpen && (
        <LicenseDialog
          info={license}
          revoked={licenseRevoked}
          onRefresh={refreshLicense}
          onClose={() => { setLicenseOpen(false); setLicenseRevoked(false); }}
        />
      )}
      {compare && (
        <DraftCompare
          saved={compare.saved}
          current={activeDoc.content}
          path={activeDoc.path ?? ""}
          onClose={() => setCompare(null)}
        />
      )}
      {confirmReq && (
        <ConfirmDialog
          message={confirmReq.message}
          saveLabel={confirmReq.saveLabel}
          onResolve={confirmDiscardCb}
          onCancel={confirmCancelCb}
          onSave={confirmSaveCb}
        />
      )}
      <CommandPalette
        commands={paletteCommands}
        labels={{ placeholder: t("cmdk.placeholder"), empty: t("cmdk.empty") }}
      />
      {toast && (
        <div
          className={`${toast.tone === "info" ? "toast" : `toast toast--${toast.tone}`}${toastLeaving ? " rt-leaving" : ""}`}
          role={toast.tone === "error" ? "alert" : "status"}
          onClick={dismissToast}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
