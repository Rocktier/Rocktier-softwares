// 阶段 346 · 子包三：CM6 Live Preview 引擎（第一阶段）。
//
// 纯函数部分（computeLiveTokens）可在 CI 的 vitest 里直接测；
// ViewPlugin 只负责把 token 映射成 Decoration。
// 光标所在区域不隐藏标记，保证可编辑性；图片用 WidgetType 就地渲染。
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { RangeSetBuilder } from "@codemirror/state";

export type LiveToken =
  | { kind: "heading"; from: number; to: number; level: number; markTo: number }
  | { kind: "strong" | "em" | "code"; from: number; to: number; markFrom: number; markTo: number }
  | { kind: "link"; from: number; to: number; textFrom: number; textTo: number; urlFrom: number; urlTo: number }
  | { kind: "image"; from: number; to: number; alt: string; url: string }
  | { kind: "blockquote"; from: number; to: number; markTo: number }
  | { kind: "rule"; from: number; to: number };

const HEADING = /^(#{1,6})\s+.*$/gm;
const BLOCKQUOTE = /^>\s?.*$/gm;
const RULE = /^(?:---|\*\*\*|___)\s*$/gm;

function cursorIn(from: number, to: number, cursor: number): boolean {
  return cursor >= from - 1 && cursor <= to + 1;
}

function collect(re: RegExp, text: string, fn: (m: RegExpExecArray) => LiveToken | null, out: LiveToken[]) {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const t = fn(m);
    if (t) out.push(t);
  }
}

export function computeLiveTokens(text: string, cursor: number): LiveToken[] {
  const out: LiveToken[] = [];

  collect(HEADING, text, (m) => {
    const from = m.index;
    const to = from + m[0].length;
    const level = m[1].length;
    // 光标在本行时不隐藏标记，保证可编辑；离开后只留标题文字。
    const markTo = cursor >= from && cursor <= to ? from : from + level + 1;
    return { kind: "heading", from, to, level, markTo };
  }, out);
  collect(BLOCKQUOTE, text, (m) => {
    const from = m.index;
    const to = from + m[0].length;
    const markTo = cursor >= from && cursor <= to ? from : from + (m[0].startsWith("> ") ? 2 : 1);
    return { kind: "blockquote", from, to, markTo };
  }, out);
  collect(RULE, text, (m) => {
    const from = m.index;
    return { kind: "rule", from, to: from + m[0].length };
  }, out);

  const inline = /(\*\*|__)(.+?)\1|(\*|_)(.+?)\3|`([^`]+)`|!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = inline.exec(text))) {
    const from = m.index;
    const to = from + m[0].length;
    // 光标在这一段里：保留原始标记，避免编辑时字符跳动。
    if (cursorIn(from, to, cursor)) continue;

    if (m[2] !== undefined) {
      out.push({ kind: "strong", from, to, markFrom: from, markTo: from + 2 });
    } else if (m[4] !== undefined) {
      out.push({ kind: "em", from, to, markFrom: from, markTo: from + 1 });
    } else if (m[5] !== undefined) {
      out.push({ kind: "code", from, to, markFrom: from, markTo: from + 1 });
    } else if (m[6] !== undefined || m[7] !== undefined) {
      const alt = m[6] ?? "";
      const url = m[7] ?? "";
      out.push({ kind: "image", from, to, alt, url });
    } else if (m[8] !== undefined || m[9] !== undefined) {
      const label = m[8] ?? "";
      const url = m[9] ?? "";
      const textFrom = from + 1;
      out.push({
        kind: "link",
        from,
        to,
        textFrom,
        textTo: textFrom + label.length,
        urlFrom: textFrom + label.length + 2,
        urlTo: textFrom + label.length + 2 + url.length,
      });
    }
  }
  return out.sort((a, b) => a.from - b.from || b.to - a.to);
}

class ImageWidget extends WidgetType {
  constructor(readonly url: string, readonly alt: string) {
    super();
  }
  eq(other: ImageWidget) {
    return other.url === this.url && other.alt === this.alt;
  }
  toDOM() {
    const img = document.createElement("img");
    img.src = this.url;
    img.alt = this.alt;
    img.className = "cm-live-image";
    img.loading = "lazy";
    img.onerror = () => {
      const span = document.createElement("span");
      span.className = "cm-live-image-missing";
      span.textContent = `🖼 ${this.alt || this.url}`;
      img.replaceWith(span);
    };
    return img;
  }
  ignoreEvent() {
    return false;
  }
}

const HEADING_SIZE = ["1.75em", "1.5em", "1.3em", "1.15em", "1.05em", "1em"];
const styleDeco = (style: string) => Decoration.mark({ attributes: { style } });
const headingDeco = (level: number) =>
  Decoration.mark({
    class: `cm-live-h${level}`,
    attributes: { style: `font-size:${HEADING_SIZE[level - 1]};font-weight:650;line-height:1.35` },
  });

function buildDecorations(view: EditorView): DecorationSet {
  const text = view.state.doc.toString();
  const cursor = view.state.selection.main.head;
  const items: { from: number; to: number; d: Decoration }[] = [];
  const push = (from: number, to: number, d: Decoration) => items.push({ from, to, d });

  for (const t of computeLiveTokens(text, cursor)) {
    if (t.kind === "heading") {
      // mark 与 replace 不能重叠：有隐藏标记时只给文字上样式，标记另行替换。
      if (t.markTo > t.from) {
        push(t.from, t.markTo, Decoration.replace({}));
        push(t.markTo, t.to, headingDeco(t.level));
      } else {
        push(t.from, t.to, headingDeco(t.level));
      }
    }
    else if (t.kind === "blockquote") {
      if (t.markTo > t.from) push(t.from, t.markTo, Decoration.replace({}));
      push(t.markTo, t.to, Decoration.mark({ class: "cm-live-quote", attributes: { style: "border-left:3px solid var(--border,#444);padding-left:10px;color:var(--text-secondary,#aaa)" } }));
    }
    else if (t.kind === "rule") push(t.from, t.to, Decoration.mark({ class: "cm-live-rule" }));
    else if (t.kind === "image") push(t.from, t.to, Decoration.replace({ widget: new ImageWidget(t.url, t.alt) }));
    else if (t.kind === "strong") {
      push(t.markFrom, t.markFrom + 2, Decoration.replace({}));
      push(t.markFrom + 2, t.to - 2, styleDeco("font-weight:700"));
      push(t.to - 2, t.to, Decoration.replace({}));
    } else if (t.kind === "em") {
      push(t.markFrom, t.markFrom + 1, Decoration.replace({}));
      push(t.markFrom + 1, t.to - 1, styleDeco("font-style:italic"));
      push(t.to - 1, t.to, Decoration.replace({}));
    } else if (t.kind === "code") {
      push(t.from, t.markFrom + 1, Decoration.replace({}));
      push(t.markFrom + 1, t.to - 1, styleDeco("font-family:var(--mono,monospace);background:rgba(127,127,127,.18);border-radius:3px;padding:0 3px"));
      push(t.to - 1, t.to, Decoration.replace({}));
    } else if (t.kind === "link") {
      push(t.from, t.textFrom, Decoration.replace({}));
      push(t.textFrom, t.textTo, styleDeco("color:var(--accent,#4a7dff);text-decoration:underline"));
      push(t.textTo, t.to, Decoration.replace({}));
    }
  }

  items.sort((a, b) => a.from - b.from || (a.to === a.from ? 1 : 0) - (b.to === b.from ? 1 : 0) || a.to - b.to);
  const builder = new RangeSetBuilder<Decoration>();
  for (const it of items) builder.add(it.from, it.to, it.d);
  return builder.finish();
}

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet || update.viewportChanged) {
        this.decorations = buildDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

export const livePreviewTheme = EditorView.baseTheme({
  ".cm-live-h1": { fontSize: "1.9em", fontWeight: "700" },
  ".cm-live-h2": { fontSize: "1.55em", fontWeight: "650" },
  ".cm-live-h3": { fontSize: "1.3em", fontWeight: "600" },
  ".cm-live-h4": { fontSize: "1.15em", fontWeight: "600" },
  ".cm-live-h5": { fontSize: "1.05em", fontWeight: "600" },
  ".cm-live-h6": { fontSize: "1em", fontWeight: "600" },
  ".cm-live-strong": { fontWeight: "700" },
  ".cm-live-em": { fontStyle: "italic" },
  ".cm-live-code": { fontFamily: "var(--mono)", background: "var(--code-bg, rgba(127,127,127,.15))" },
  ".cm-live-link": { color: "var(--accent, #4a7dff)", textDecoration: "underline" },
  ".cm-live-quote": { borderLeft: "3px solid var(--border)", paddingLeft: "10px", color: "var(--text-secondary)" },
  ".cm-live-rule": { borderTop: "1px solid var(--border)" },
  ".cm-live-image": { maxWidth: "100%", borderRadius: "8px", display: "block", margin: "6px 0" },
  ".cm-live-image-missing": { fontSize: "12px", opacity: "0.6" },
});