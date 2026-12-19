import { useRef, useState } from "react";
import { createPortal } from "react-dom";

/* 设置节标题旁的 (i)：把解释性段落从面板里挪出去，按需悬停/聚焦取。
 *
 * 既保留原生 title / aria-label 语义（满足静态契约与无障碍），又通过
 * createPortal + fixed 定位渲染自研毛玻璃微浮层，彻底绕过 rail 的
 * overflow-y:auto 裁切，同时避免系统原生延迟黑框打架。
 */
export function InfoTip({ text }: { text: string }) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const show = () => {
    const el = btnRef.current;
    if (!el) return;
    el.removeAttribute("title");
    const r = el.getBoundingClientRect();
    const maxW = 240;
    const left = Math.max(12, Math.min(r.left + r.width / 2 - maxW / 2, window.innerWidth - maxW - 12));
    const top = Math.max(12, r.top - 8);
    setPos({ left, top });
  };

  const hide = () => {
    btnRef.current?.setAttribute("title", text);
    setPos(null);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="info-tip"
        title={text}
        aria-label={text}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
      >
        i
      </button>
      {pos && typeof document !== "undefined"
        ? createPortal(
            <div
              className="info-popover"
              role="tooltip"
              style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
            >
              {text}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
