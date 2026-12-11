// 阶段 346：CM6 Live 视图（第四视图）。默认编辑器仍是 textarea；
// 此视图用于增量行内渲染，FindReplace/滚动同步暂不接入，切回其它视图即可使用。
import { useEffect, useRef } from "react";
import { EditorView, keymap } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { searchKeymap } from "@codemirror/search";
import { livePreview, livePreviewTheme } from "../editor/livePreview";

interface Props {
  content: string;
  onChange: (content: string) => void;
  onCursor?: (line: number, col: number) => void;
}

export function LiveEditor({ content, onChange, onCursor }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const callbacks = useRef({ onChange, onCursor });
  callbacks.current = { onChange, onCursor };

  useEffect(() => {
    if (!host.current) return;
    const instance = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: content,
        extensions: [
          history(),
          markdown(),
          EditorView.lineWrapping,
          livePreview,
          livePreviewTheme,
          EditorView.updateListener.of((u) => {
            if (u.docChanged) callbacks.current.onChange(u.state.doc.toString());
            if ((u.docChanged || u.selectionSet) && callbacks.current.onCursor) {
              const head = u.state.selection.main.head;
              const line = u.state.doc.lineAt(head);
              callbacks.current.onCursor(line.number, head - line.from + 1);
            }
          }),
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        ],
      }),
    });
    view.current = instance;
    return () => {
      instance.destroy();
      view.current = null;
    };
    // 只在挂载时建视图；外部内容变化由下面同步。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const instance = view.current;
    if (!instance) return;
    const current = instance.state.doc.toString();
    if (current === content) return;
    instance.dispatch({ changes: { from: 0, to: current.length, insert: content } });
  }, [content]);

  return <div className="live-editor" ref={host} />;
}