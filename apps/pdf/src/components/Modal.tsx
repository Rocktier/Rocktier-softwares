import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { IconClose } from './Logo';

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}

export function Modal({ title, onClose, children, footer }: ModalProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    // 记住是谁打开的：关闭后要把焦点还回去，否则键盘用户回到 BODY 就丢了位置（R7）。
    restoreRef.current = document.activeElement as HTMLElement | null;
    // 焦点落到「第一个有意义的控件」而不是对话框容器本身：落在容器上等于
    // 让用户再 Tab 一次才够到输入框（2026-10-25 审计提过，R7 补齐）。
    const box = boxRef.current;
    const first = box?.querySelector<HTMLElement>(
      'input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), .modal-body button:not(:disabled)',
    );
    (first ?? box)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      // 触发按钮可能已经不存在（例如整行被删掉），所以不检查就直接调用，
      // 浏览器对已卸载节点 focus() 是静默无效，不会抛错。
      restoreRef.current?.focus?.();
    };
  }, [onClose]);

  return (
    <div className="overlay" onMouseDown={onClose} role="presentation">
      <div
        ref={boxRef}
        className="modal"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-header">
          <h3>{title}</h3>
          <button className="btn btn-icon" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-footer">{footer}</div> : null}
      </div>
    </div>
  );
}
