import { useState, useEffect, useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";
import { useTranslation } from "../hooks/useTranslation";
import JournalEditor from "./JournalEditor";
import MoodPicker from "./MoodPicker";
import OnThisDay from "./OnThisDay";
import { todayISO } from "../utils/date";
import { isLicenseExpiredError } from "../services/license";

interface DiaryEntry {
  date: string;
  title?: string;
  content: string;
  mood: string | null;
  custom_mood: string | null;
  images: Array<{ id: string; filename: string; caption?: string }>;
  created_at: string;
  updated_at: string;
}

interface Props {
  date: string;
  /** 试用已到期且未激活：正文里先给出明确提示，别让用户写完点 Done 才发现存不下。 */
  licenseExpired?: boolean;
  /**
   * 「完成」按钮：立即落盘（若有未存改动）后退出编辑器。
   * 保存失败时不调用 onDone —— 调用方无需处理失败，编辑器会留在原地，
   * 错误已在页脚状态条上显示。
   */
  onDone?: () => void;
  /** 「那年今日」条目被点开：切到那一天。不传则整块不出现（只用来看，不跳）。 */
  onOpenDate?: (date: string) => void;
}

type SaveStatus = "idle" | "saving" | "saved" | "unsaved";

let reviewRequested = false;
function requestReviewOnce() {
  if (reviewRequested) return;
  reviewRequested = true;
  invoke("request_app_review").catch(() => { reviewRequested = false; });
}

export default function Editor({ date, licenseExpired = false, onDone, onOpenDate }: Props) {
  const { locale } = useTranslation();
  const [content, setContent] = useState("");
  const [title, setTitle] = useState<string | undefined>(undefined);
  const [mood, setMood] = useState<string | null>(null);
  const [customMood, setCustomMood] = useState("");
  const [exists, setExists] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Force remount editor when date changes
  const [editorKey, setEditorKey] = useState(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // dirty 的同步镜像：卸载回调只能读到 ref（闭包里的 dirty 会是旧值）。
  const dirtyRef = useRef(false);
  // 用户编辑序号：保存返回时用它判断「落盘的是不是最新内容」，
  // 避免保存期间的新输入被一次旧的成功回调盖成「已保存」。
  const editSeqRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setEditorKey((k) => k + 1);
    setSaveStatus("idle");
    if (saveTimer.current) clearTimeout(saveTimer.current);

    invoke<DiaryEntry | null>("load_diary", { date })
      .then((entry) => {
        if (cancelled) return;
        if (entry) {
          // First load: ensure content is valid HTML for the rich-text editor.
          setContent(toStyledHtml(entry.content || ""));
          setTitle(entry.title);
          setMood(entry.mood || null);
          setCustomMood(entry.custom_mood || "");
          setExists(true);
        } else {
          setContent("");
          setTitle(undefined);
          setMood(null);
          setCustomMood("");
          setExists(false);
        }
        setDirty(false);
        dirtyRef.current = false;
        editSeqRef.current = 0;
        // 只有从磁盘读到的记录才算「已保存」；空白的新文档没有落盘过任何东西。
        setSaveStatus(entry ? "saved" : "idle");
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(errorText(e));
        setContent("");
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [date]);

  // Tiptap emits HTML — wrap the (possibly markdown) string so it renders
  // correctly when re-edited in the rich-text editor.
  // 一切「用户编辑」入口统一走这里：发生输入就立刻离开 saved 态。
  // 程序化回填（加载文档、日期切换、外部同步）不走 onChange ——
  // JournalEditor 用 emitUpdate:false 写回，所以这里只会收到真实编辑（含用户撤销/重做）。
  const markDirty = useCallback(() => {
    editSeqRef.current += 1;
    setDirty(true);
    dirtyRef.current = true;
    setSaveStatus("unsaved");
  }, []);

  const internalSetContent = useCallback((raw: string) => {
    setContent(toStyledHtml(raw));
    setError(null);
    markDirty();
  }, [markDirty]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    setError(null);
    setSaveStatus("saving");
    const seq = editSeqRef.current;
    try {
      await invoke("save_diary", {
        date,
        title,
        content,
        mood,
        // 自定义心情此前写成 `mood === "custom" ? null : null` —— 两支同值，
        // 输入的文本永远不会落盘（Batch 1 尾单）。现在：选了自定义心情且填了名字才存。
        customMood: mood === "custom" ? customMood.trim() || null : null,
        images: [],
      });
      // 落盘期间又有新编辑 → 这次成功只代表旧内容，状态仍应是「未保存」。
      const stillLatest = seq === editSeqRef.current;
      setSaveStatus(stillLatest ? "saved" : "unsaved");
      setDirty(!stillLatest);
      dirtyRef.current = !stillLatest;
      // 首次自动保存后这一天就有记录了 —— 删除入口从这里开始显示。
      setExists(true);
      requestReviewOnce();
      return stillLatest;
    } catch (e: unknown) {
      setError(errorText(e));
      setSaveStatus("unsaved");
      return false;
    }
  }, [date, title, content, mood, customMood]);

  /** 「我写完了」：先落盘再退出。存失败就留在编辑器里（错误已在页脚显示），
   *  否则用户会带着未保存的内容离开 —— 语义上这才是「结束」的含义。 */
  const handleDone = useCallback(async () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (dirtyRef.current) {
      const ok = await handleSave();
      if (!ok) return;
    }
    onDone?.();
  }, [handleSave, onDone]);

  /** 删除这一天的记录：两步确认（3 秒内再点一次才执行）。
   *  删除不可恢复，但不像销毁整库那样值得输字确认 —— 摩擦够用就好。
   *  成功后必须压住「卸载落盘」（dirtyRef=false），
   *  否则未存改动会在卸载时回写，把刚删的记录原地复活。 */
  const handleDelete = useCallback(async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      window.setTimeout(() => setConfirmDelete(false), 3000);
      return;
    }
    if (saveTimer.current) clearTimeout(saveTimer.current);
    dirtyRef.current = false;
    setDirty(false);
    setError(null);
    try {
      await invoke("delete_diary", { date });
      setContent("");
      setTitle(undefined);
      setMood(null);
      setCustomMood("");
      setExists(false);
      setSaveStatus("saved");
      onDone?.();
    } catch (e: unknown) {
      setError(errorText(e));
      setConfirmDelete(false);
    }
  }, [confirmDelete, date, onDone]);

  // 卸载时（切视图 / 关窗）立刻落盘。此前只有「窗口失焦」+ 1.5s 防抖两条路径：
  // blur 不冒泡，元素失焦不会触发 window 的 blur，所以在防抖窗口内点侧栏切视图
  // 既不等满定时器也不失焦 —— 那 1.5 秒内的输入会静默丢失。
  const saveRef = useRef(handleSave);
  saveRef.current = handleSave;
  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (dirtyRef.current) void saveRef.current();
    },
    []
  );

  // Auto-save: debounced 1500ms after last dirty change.
  // 状态由 markDirty 负责：编辑一发生就显示「未保存」，防抖窗口内不再谎报 saved；
  // 定时器真正调用 handleSave 时才切到「保存中」，落盘成功才回到「已保存」。
  useEffect(() => {
    if (!dirty) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      handleSave();
    }, 1500);
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, title, mood, customMood]);

  // On blur (window loses focus): save immediately if dirty.
  useEffect(() => {
    const onBlur = () => {
      if (!dirty) return;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      handleSave();
    };
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [dirty, handleSave]);

  // Listen for Cmd/Ctrl+S (immediate save, bypass debounce)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        if (saveTimer.current) clearTimeout(saveTimer.current);
        handleSave();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [handleSave]);

  const wordCount = countWords(content);
  // Count the rendered text, not the HTML markup length.
  const charCount = stripHtml(content).length;

  if (loading) {
    // Skeleton — no text that implies network I/O; local disk read is near-instant
    return <div className="editor" aria-busy="true" />;
  }

  return (
    <div className="editor">
      <div className="editor-header">
        <div className="editor-date-stack">
          <span className="editor-weekday">{formatWeekday(date, locale)}</span>
          <h2 className="editor-date">{formatDateHeading(date, locale)}</h2>
        </div>
        {/* 心情此前直接接 setMood，不置 dirty —— 只改心情不动正文时，
            记录不会落盘，刷新后心情丢失。 */}
        <MoodPicker
          selected={mood}
          onSelect={(m) => {
            setMood(m);
            markDirty();
          }}
        />
        {/* 「完成」= 结束本次记录（落盘 + 退出编辑器）。保存状态由页脚的
            .editor-save-status 常驻显示，不再占用一个假动作按钮。 */}
        <button
          onClick={handleDone}
          disabled={saveStatus === "saving"}
          className={`editor-done${dirty ? " dirty" : ""}`}
          title={t("editor.doneHint")}
        >
          {saveStatus === "saving" ? t("editor.saving") : t("editor.done")}
        </button>
      </div>

      {licenseExpired && (
        <div className="editor-license-notice" role="status">
          {t("editor.licenseExpiredNotice")}
        </div>
      )}

      {/* 「那年今日」：只在看今天时出现，且只在真有往年同日记录时出现。
          位置在后头之下、正文之上 —— 它是「顺便看一眼」的东西，
          占住第一行会让每天打开的人都得先跨过它。 */}
      {onOpenDate && (
        <OnThisDay
          date={date}
          isToday={date === todayISO()}
          locale={locale}
          onOpen={onOpenDate}
        />
      )}

      {mood === "custom" && (
        <div className="editor-custom-mood">
          <input
            type="text"
            className="editor-custom-mood-input"
            placeholder={t("mood.customPlaceholder")}
            maxLength={24}
            value={customMood}
            onChange={(e) => {
              setCustomMood(e.target.value);
              markDirty();
            }}
          />
        </div>
      )}

      <div className="editor-title-input-wrap">
        <input
          type="text"
          className="editor-title-input"
          placeholder={t("editor.titlePlaceholder")}
          value={title || ""}
          onChange={(e) => {
            setTitle(e.target.value || undefined);
            markDirty();
          }}
        />
      </div>

      <div className="editor-body">
        <JournalEditor
          key={editorKey}
          content={content}
          onChange={internalSetContent}
        />
      </div>

      <div className="editor-footer">
        <span className="editor-wordcount">
          {t("editor.wordsChars", { w: wordCount, c: charCount })}
        </span>
        <span className="editor-save-status" aria-live="polite">
          {saveStatus === "saving" && <span className="sv-saving">{t("editor.saving")}</span>}
          {saveStatus === "saved" && <span className="sv-saved">{t("editor.saved")}</span>}
          {saveStatus === "unsaved" && <span className="sv-unsaved">{t("editor.unsaved")}</span>}
        </span>
        {error && <span className="editor-error">{error}</span>}
        {exists && (
          <button
            onClick={handleDelete}
            className={`editor-delete${confirmDelete ? " arming" : ""}`}
            title={t("editor.deleteHint")}
          >
            {confirmDelete ? t("editor.deleteConfirm") : t("editor.delete")}
          </button>
        )}
      </div>
    </div>
  );
}

/** Rust 闸门的 LICENSE_EXPIRED 是机器码，不是给用户看的句子。
 *  到期拦截翻成可行动的提示；其余错误保留原文，不掩盖真实原因。 */
function errorText(e: unknown): string {
  if (isLicenseExpiredError(e)) return t("editor.licenseExpired");
  return e instanceof Error ? e.message : String(e);
}

function formatWeekday(iso: string, locale: string): string {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString(locale, { weekday: "long" });
}

function formatDateHeading(iso: string, locale: string): string {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString(locale, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/**
 * Count words — CJK / kana / Hangul characters count 1 each; Latin runs split
 * on whitespace. e.g. "你好 world" → 3 (你 + 好 + world). Uses Intl.Segmenter
 * when available (correct per-language segmentation) and falls back to a
 * script-range heuristic.
 */
function countWords(html: string): number {
  const text = stripHtml(html);
  if (!text.trim()) return 0;
  const SegmenterCtor = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (SegmenterCtor) {
    const seg = new SegmenterCtor(undefined, { granularity: "word" });
    let n = 0;
    for (const s of seg.segment(text)) {
      if (s.isWordLike) n++;
    }
    return n;
  }
  // Fallback: count CJK/kana/Hangul per character, other runs per whitespace word.
  const cjk = (
    text.match(/[㐀-䶿一-鿿豈-﫿぀-ヿ가-힣]/gu) || []
  ).length;
  const latin = text
    .replace(/[㐀-䶿一-鿿豈-﫿぀-ヿ가-힣]/gu, " ")
    .split(/\s+/)
    .filter(Boolean).length;
  return cjk + latin;
}

/** Convert legacy plain-text / markdown into styled HTML paragraphs. */
function toStyledHtml(raw: string): string {
  if (!raw.trim()) return "";
  // Already HTML?
  if (/<\/?[a-z][\s\S]*>/i.test(raw)) return raw;
  const escaped = raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return escaped
    .split(/\n{2,}/)
    .map((p) => {
      const inline = p
        .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/\*(.+?)\*/g, "<em>$1</em>")
        .replace(/`(.+?)`/g, "<code>$1</code>")
        .replace(/\n/g, "<br>");
      return `<p>${inline}</p>`;
    })
    .join("");
}

/**
 * Strip HTML markup for word / char count. Kept in step with the backend's
 * strip_html (vault.rs): drop <script>/<style> blocks wholesale, replace every
 * remaining tag with a space, decode the common entities (&amp; last).
 */
function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}
