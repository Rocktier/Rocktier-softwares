/**
 * 富文本格式条（2026-10-04，Tiptap）。
 *
 * 放在**编辑区正上方**而不是顶部 Toolbar：顶部那条装的是对文档的动作
 * （新建、打开、导入、导出），格式是对**当前选区**的动作 —— 混在一起会让
 * 两类东西互相干扰，且用户在长文档里滚到中间时够不到顶部。
 *
 * ## 交互模型跟随国外用户肌肉记忆
 * Notion / Google Docs 的预期是：**看得见的格式按钮 + markdown 输入规则**。
 * 所以这里既给按钮（点得着、可发现），也保留 Tiptap 的输入规则
 * （打 `**粗体**` 自动变粗）—— 熟手用后者，生手用前者，两条路都通。
 *
 * ## 为什么改成选区悬浮气泡（Bubble Menu，2026-12-26）
 * 常驻一条会永久吃掉稿纸顶部一行高度；长文稿写作时纸面空间比按钮可发现性更贵。
 * 现在只在富文本**存在非空选区**时出现，跟随选区定位并限位在视口内（沿用 SlashMenu
 * 的 fixed + coordsAtPos 先例），空选区/失焦即隐藏；按钮的 mousedown preventDefault
 * 保住选区，键盘与读屏语义保持不变。
 *
 * ## 无障碍
 * 每个按钮带 `aria-pressed`（反映当前选区的状态，不只是「点过」）与
 * `aria-label`；`title` 与 `aria-label` 同源（都走 i18n 键），避免出现
 * 「悬停显示英文、屏幕阅读器念中文」这种分裂。
 */
import { memo, useEffect, useReducer, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { t } from "../i18n";

interface Props {
  editor: Editor | null;
}

/** 工具栏用到的 i18n 键 —— 字面量联合，写错键名编译不过。 */
type LabelKey =
  | "rt.toolbarLabel" | "rt.addLink" | "rt.removeLinkConfirm"
  | "dlg.cancel" | "dlg.insert" | "dlg.remove"
  | "rt.undo" | "rt.redo"
  | "rt.bold" | "rt.italic" | "rt.strike" | "rt.h1" | "rt.h2"
  | "rt.bulletList" | "rt.orderedList" | "rt.taskList"
  | "rt.blockquote" | "rt.codeBlock" | "rt.link";

type FormatId =
  | "undo" | "redo"
  | "bold" | "italic" | "strike"
  | "h1" | "h2"
  | "bulletList" | "orderedList" | "taskList"
  | "blockquote" | "codeBlock"
  | "link";

/** 每一项怎么「问编辑器当前状态」与「怎么执行」。
 *  两件事必须成对：只做执行不做状态查询，按钮就永远不高亮；
 *  只做状态查询不执行，按钮就是摆设。
 *  undo/redo 没有「激活」语义，只有「可不可用」——用 disabled 字段。 */
const ITEMS: ReadonlyArray<{
  id: FormatId;
  labelKey: LabelKey;
  /** 返回该格式在当前选区是否生效（undo/redo 无此语义） */
  active?: (e: Editor) => boolean;
  /** 就地执行的格式动作；需要用户输入/确认的（链接）不走这里 */
  run?: (e: Editor) => void;
  /** 返回该按钮是否应当禁用（undo/redo 在栈空时置灰） */
  disabled?: (e: Editor) => boolean;
}> = [
  { id: "undo", labelKey: "rt.undo",
    run: (e) => e.chain().focus().undo().run(),
    disabled: (e) => !e.can().undo() },
  { id: "redo", labelKey: "rt.redo",
    run: (e) => e.chain().focus().redo().run(),
    disabled: (e) => !e.can().redo() },
  { id: "bold", labelKey: "rt.bold",
    active: (e) => e.isActive("bold"), run: (e) => e.chain().focus().toggleBold().run() },
  { id: "italic", labelKey: "rt.italic",
    active: (e) => e.isActive("italic"), run: (e) => e.chain().focus().toggleItalic().run() },
  { id: "strike", labelKey: "rt.strike",
    active: (e) => e.isActive("strike"), run: (e) => e.chain().focus().toggleStrike().run() },
  { id: "h1", labelKey: "rt.h1",
    active: (e) => e.isActive("heading", { level: 1 }),
    run: (e) => e.chain().focus().toggleHeading({ level: 1 }).run() },
  { id: "h2", labelKey: "rt.h2",
    active: (e) => e.isActive("heading", { level: 2 }),
    run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run() },
  { id: "bulletList", labelKey: "rt.bulletList",
    active: (e) => e.isActive("bulletList"), run: (e) => e.chain().focus().toggleBulletList().run() },
  { id: "orderedList", labelKey: "rt.orderedList",
    active: (e) => e.isActive("orderedList"), run: (e) => e.chain().focus().toggleOrderedList().run() },
  { id: "taskList", labelKey: "rt.taskList",
    active: (e) => e.isActive("taskList"), run: (e) => e.chain().focus().toggleTaskList().run() },
  { id: "blockquote", labelKey: "rt.blockquote",
    active: (e) => e.isActive("blockquote"), run: (e) => e.chain().focus().toggleBlockquote().run() },
  { id: "codeBlock", labelKey: "rt.codeBlock",
    active: (e) => e.isActive("codeBlock"), run: (e) => e.chain().focus().toggleCodeBlock().run() },
  // 链接要先问 URL 或确认删除，用条内的对话框（下方 LinkDialog），
  // 不再调 window.prompt/prompt —— 系统弹窗不跟主题、在深色下刺眼。
  { id: "link", labelKey: "rt.link", active: (e) => e.isActive("link") },
];

/* 极简图标：全部 16×16、stroke 走 currentColor，与家族 .icon-btn / .tbar-btn 同规范。
   刻意不引图标库 —— 12 个图标撑不起一个依赖，而这几个 path 手写更可控。 */
function Icon({ id }: { id: FormatId }) {
  const common = {
    width: 15, height: 15, viewBox: "0 0 16 16", fill: "none",
    stroke: "currentColor", strokeWidth: 1.5,
    strokeLinecap: "round" as const, strokeLinejoin: "round" as const,
  };
  switch (id) {
    case "undo":
      return <svg {...common}><path d="M3.5 6.5h6a3.5 3.5 0 0 1 0 7H6" /><path d="M6 3.5 3 6.5l3 3" /></svg>;
    case "redo":
      return <svg {...common}><path d="M12.5 6.5h-6a3.5 3.5 0 0 0 0 7H10" /><path d="M10 3.5l3 3-3 3" /></svg>;
    case "bold":
      return <svg {...common}><path d="M4.5 3h4a2.5 2.5 0 0 1 0 5h-4z" /><path d="M4.5 8h4.6a2.5 2.5 0 0 1 0 5H4.5z" /></svg>;
    case "italic":
      return <svg {...common}><line x1="6.5" y1="3" x2="9.5" y2="3" /><line x1="5.5" y1="13" x2="8.5" y2="13" /><line x1="9.5" y1="3" x2="6.5" y2="13" /></svg>;
    case "strike":
      return <svg {...common}><path d="M3 8h10" /><path d="M5.5 5.2A2.6 2.6 0 0 1 8 3.8c1.5 0 2.6.7 2.6 1.9" /><path d="M10.5 10.8A2.6 2.6 0 0 1 8 12.2c-1.5 0-2.6-.7-2.6-1.9" /></svg>;
    case "h1":
      return <svg {...common}><path d="M3 4v8M7 4v8M3 8h4" /><path d="M10.5 5.2c.6-.5 1.7-.4 1.7.6V12" /></svg>;
    case "h2":
      return <svg {...common}><path d="M2.5 4v8M6.5 4v8M2.5 8h4" /><path d="M9.5 5.4c0-1 1.9-1.2 2.2-.2.3 1-2.2 2-2.2 3.8h2.4" /></svg>;
    case "bulletList":
      return <svg {...common}><circle cx="3.2" cy="4.2" r="1" /><circle cx="3.2" cy="8" r="1" /><circle cx="3.2" cy="11.8" r="1" /><line x1="6" y1="4.2" x2="13" y2="4.2" /><line x1="6" y1="8" x2="13" y2="8" /><line x1="6" y1="11.8" x2="13" y2="11.8" /></svg>;
    case "orderedList":
      return <svg {...common}><path d="M2.6 3.4l1.3-.7v3.6" /><path d="M2.4 7.1h2v1.3h-2zM2.4 10.6h2v1.3h-2z" /><line x1="6" y1="4" x2="13.5" y2="4" /><line x1="6" y1="8" x2="13.5" y2="8" /><line x1="6" y1="12" x2="13.5" y2="12" /></svg>;
    case "taskList":
      return <svg {...common}><path d="M2 4.4l1.4 1.4L5.8 3" /><path d="M2 11.6l1.4 1.4L5.8 10.6" /><line x1="7.6" y1="4.6" x2="13.5" y2="4.6" /><line x1="7.6" y1="11.8" x2="13.5" y2="11.8" /></svg>;
    case "blockquote":
      return <svg {...common}><path d="M3 12V7.2c0-1.6.9-2.6 2.4-3M8 12V7.2c0-1.6.9-2.6 2.4-3" /></svg>;
    case "codeBlock":
      return <svg {...common}><rect x="2.2" y="3.2" width="11.6" height="9.6" rx="1.6" /><path d="M6 6.6L4.4 8 6 9.4M10 6.6L11.6 8 10 9.4" /></svg>;
    case "link":
      return <svg {...common}><path d="M6.6 9.4a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7l-1 1" /><path d="M9.4 6.6a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l1-1" /></svg>;
  }
}

/* 链接对话框：视觉复用许可对话框的 overlay / dialog / field / footer 类，
   不另起一套控件；原生 prompt/confirm 是系统白框，深色主题下既刺眼也不可主题化。
   Esc / 点遮罩取消，Enter 提交（与浏览器 prompt 的肌肉记忆一致）。 */
function LinkDialog({ mode, initial, onCancel, onDone }: {
  mode: "add" | "remove";
  initial: string;
  onCancel: () => void;
  onDone: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") { ev.preventDefault(); onCancel(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="license-overlay" onMouseDown={onCancel} role="presentation">
      <div
        className="license-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="rt-link-dialog-title"
      >
        {mode === "add" ? (
          <>
            <div className="license-header"><h3 id="rt-link-dialog-title">{t("rt.addLink")}</h3></div>
            <div className="license-body">
              <div className="license-field">
                <input
                  autoFocus
                  aria-label="URL"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onDone(value); } }}
                />
              </div>
            </div>
            <div className="license-footer">
              <span className="license-footer-spacer" />
              <button type="button" onClick={onCancel}>{t("dlg.cancel")}</button>
              <button
                type="button"
                className="license-activate"
                onClick={() => onDone(value)}
                disabled={!value.trim()}
              >
                {t("dlg.insert")}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="license-header"><h3 id="rt-link-dialog-title">{t("rt.removeLinkConfirm")}</h3></div>
            <div className="license-footer">
              <span className="license-footer-spacer" />
              <button type="button" onClick={onCancel}>{t("dlg.cancel")}</button>
              <button type="button" className="license-activate" onClick={() => onDone("")}>
                {t("dlg.remove")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export const RichTextToolbar = memo(function RichTextToolbar({ editor }: Props) {
  /* active/禁用状态要跟选区与文档状态实时走 —— 编辑器实例本身不变（memo 会把它
     挡住），必须显式订阅 Tiptap 的 transaction 事件触发重绘。此前没有订阅，
     按钮高亮停在第一次渲染的状态（暗病，本轮修复）。 */
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const [linkDlg, setLinkDlg] = useState<null | { mode: "add"; prev: string } | { mode: "remove" }>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    if (!editor) { setPosition(null); return; }
    const placement = () => {
      const { selection } = editor.state;
      if (selection.empty || !editor.isFocused) { setPosition(null); return; }
      const view = editor.view as unknown as {
        coordsAtPos?: (pos: number) => { left: number; right: number; top: number; bottom: number };
      };
      const start = view.coordsAtPos?.(selection.from);
      const end = view.coordsAtPos?.(selection.to);
      if (!start || !end) { setPosition(null); return; }
      const barW = wrapRef.current?.offsetWidth || 420;
      const barH = wrapRef.current?.offsetHeight || 38;
      const margin = 8;
      const center = (start.left + end.left) / 2;
      const left = Math.min(Math.max(center - barW / 2, margin), Math.max(margin, window.innerWidth - margin - barW));
      const above = Math.min(start.top, end.top) - barH - 10;
      const top = above >= margin
        ? above
        : Math.min(Math.max(start.bottom, end.bottom) + 10, Math.max(margin, window.innerHeight - margin - barH));
      setPosition((prev) => (prev && Math.abs(prev.left - left) < 0.5 && Math.abs(prev.top - top) < 0.5 ? prev : { left, top }));
    };
    const onTransaction = () => { bump(); placement(); };
    editor.on("transaction", onTransaction);
    editor.on("selectionUpdate", onTransaction);
    editor.on("focus", placement);
    editor.on("blur", placement);
    window.addEventListener("resize", placement);
    window.addEventListener("scroll", placement, true);
    placement();
    return () => {
      editor.off("transaction", onTransaction);
      editor.off("selectionUpdate", onTransaction);
      editor.off("focus", placement);
      editor.off("blur", placement);
      window.removeEventListener("resize", placement);
      window.removeEventListener("scroll", placement, true);
    };
  }, [editor]);

  const openLinkDialog = () => {
    if (!editor) return;
    // 已有链接 → 先问要不要删（避免「想改链接却先删掉了」）
    if (editor.isActive("link")) { setLinkDlg({ mode: "remove" }); return; }
    const prev = (editor.getAttributes("link").href as string | undefined) ?? "";
    setLinkDlg({ mode: "add", prev });
  };

  const applyLink = (raw: string) => {
    if (!editor) return;
    const mode = linkDlg?.mode;
    setLinkDlg(null);
    if (mode === "remove") { editor.chain().focus().unsetLink().run(); return; }
    const url = raw.trim();
    if (!url) return;
    // 缺协议就补上：用户直接粘贴 "example.com" 时 Tiptap 会当成相对路径，
    // 存进 .md 源码后别人点不开 —— 写盘前补全是最省事的时机。
    const full = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
    editor.chain().focus().setLink({ href: full }).run();
  };
  // 编辑器未挂载或没有非空选区时不占布局：气泡只在选中文字时出现。
  if (!editor) return null;

  return (
    <>
      {/* role="toolbar" 的 aria-label 要说的是**这一整条**是什么，不是第一个按钮。
         早先图省事填了 t("rt.bold")，屏幕阅读器会念「加粗，工具栏」——
         语义反了。 */}
      {position ? (
        <div
          ref={wrapRef}
          className="rt-toolbar"
          role="toolbar"
          aria-label={t("rt.toolbarLabel")}
          style={{ left: position.left, top: position.top }}
        >
          {ITEMS.map((item) => {
            const label = t(item.labelKey);
            const on = item.active ? item.active(editor) : false;
            const off = item.disabled ? item.disabled(editor) : false;
            return (
              <button
                key={item.id}
                type="button"
                className={`rt-btn${on ? " active" : ""}`}
                // `onMouseDown` + preventDefault：否则按钮会抢走编辑器选区，
                // 点了「加粗」之后光标丢失，无法继续输入 —— 这是格式条最常见的坑。
                onMouseDown={(ev) => ev.preventDefault()}
                onClick={() => (item.id === "link" ? openLinkDialog() : item.run?.(editor))}
                disabled={off}
                aria-pressed={item.active ? on : undefined}
                aria-label={label}
                title={label}
              >
                <Icon id={item.id} />
              </button>
            );
          })}
        </div>
      ) : null}
      {linkDlg ? (
        <LinkDialog
          mode={linkDlg.mode}
          initial={linkDlg.mode === "add" ? linkDlg.prev : ""}
          onCancel={() => { setLinkDlg(null); editor.commands.focus(); }}
          onDone={applyLink}
        />
      ) : null}
    </>
  );
});