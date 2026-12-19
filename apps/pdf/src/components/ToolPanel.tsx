import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { useT } from '../i18n';
import { IconClose } from './Logo';

/* 工具面板：把「居中模态」换成「右栏常驻 + 主画布可见」。
 *
 * 为什么不再是模态：水印落点、裁剪框、分割线都要看着页面调。居中弹窗把正文
 * 整块盖住，用户只能凭数字盲填，填完还不满意 —— 这三条流程的输入本来就是
 * **视觉的**。面板占住右栏，画布留在视线里，改一个数就能看见结果。
 *
 * 面板不是模态，所以不抢焦点陷阱（`useDialogA11y` 的 `aria-modal` 语义在这里
 * 是错的）；只保留 Esc 关闭这一条与既有对话框一致的键盘退路。
 */

interface ToolPanelProps {
  title: string;
  /** 一句话说明本次动作会影响哪些页（作用域永远写在标题下）。 */
  scope?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  /** 主按钮 + 取消；放这里而不是散在各面板里，保证三个工具的落点一致。 */
  footer: ReactNode;
}

export function ToolPanel({ title, scope, onClose, children, footer }: ToolPanelProps) {
  const t = useT();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <aside className="inspector tool" aria-label={title}>
      <div className="tool-head">
        <h2>{title}</h2>
        <button type="button" className="tool-close" onClick={onClose} aria-label={t('tool.close')}>
          <IconClose size={14} />
        </button>
      </div>
      {scope ? <p className="inspector-note">{scope}</p> : null}
      <div className="tool-body">{children}</div>
      <div className="tool-foot">{footer}</div>
    </aside>
  );
}

/** 面板底部按钮排：主按钮恒在右，和对话框时代一致。 */
export function ToolActions({
  onCancel,
  onRun,
  runLabel,
  cancelLabel,
  busy,
  disabled,
}: {
  onCancel: () => void;
  onRun: () => void;
  runLabel: string;
  cancelLabel: string;
  busy?: boolean;
  disabled?: boolean;
}) {
  return (
    <>
      <button type="button" className="btn" onClick={onCancel} disabled={busy}>
        {cancelLabel}
      </button>
      <button
        type="button"
        className="btn btn-primary"
        onClick={onRun}
        disabled={busy || disabled}
      >
        {runLabel}
      </button>
    </>
  );
}
