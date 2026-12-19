import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import type { PreviewSpec } from '../services/toolPreview';
import type { StampKind } from '../types';
import { ToolActions, ToolPanel } from './ToolPanel';

interface StampPanelProps {
  pageCount: number;
  onClose: () => void;
  onRun: (
    kind: StampKind,
    text: string,
    fontSize: number,
    margin: number,
    opacity: number
  ) => Promise<void>;
  /** 每次参数变化都推一份预览规格；卸载时清掉。 */
  onPreview: (spec: PreviewSpec | null) => void;
}

/**
 * 页码 / 文字水印。原来居中模态把正文整块盖住，而水印是唯一一个
 * **「要看着放」**的工具 —— 48pt 斜 45° 落在合同第几行，靠数字是填不出来的。
 * 现在它住在右栏，主画布上实时画幽灵字，改一个数就能看到落点移动。
 */
export function StampPanel({ pageCount, onClose, onRun, onPreview }: StampPanelProps) {
  const t = useT();
  const [kind, setKind] = useState<StampKind>('pageNumbers');
  const [text, setText] = useState('');
  const [fontSize, setFontSize] = useState(48);
  const [margin, setMargin] = useState(28);
  const [opacity, setOpacity] = useState(0.15);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onPreview({ kind: 'stamp', stampKind: kind, text, fontSize, margin, opacity });
  }, [kind, text, fontSize, margin, opacity, onPreview]);

  useEffect(() => () => onPreview(null), [onPreview]);

  const run = async () => {
    if (kind === 'watermark' && !text.trim()) {
      setError(t('stamp.needText'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onRun(kind, text.trim(), fontSize, margin, opacity);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ToolPanel
      title={t('stamp.title')}
      scope={t('stamp.scope', { count: pageCount })}
      onClose={onClose}
      footer={
        <ToolActions
          onCancel={onClose}
          onRun={run}
          runLabel={t('stamp.run')}
          cancelLabel={t('stamp.cancel')}
          busy={busy}
        />
      }
    >
      <div className="field">
        <label>{t('stamp.kind')}</label>
        <div className="row">
          <button
            type="button"
            className={`btn${kind === 'pageNumbers' ? ' btn-primary' : ''}`}
            onClick={() => setKind('pageNumbers')}
          >
            {t('stamp.pageNumbers')}
          </button>
          <button
            type="button"
            className={`btn${kind === 'watermark' ? ' btn-primary' : ''}`}
            onClick={() => setKind('watermark')}
          >
            {t('stamp.watermark')}
          </button>
        </div>
      </div>

      {kind === 'watermark' ? (
        <div className="field">
          <label>{t('stamp.text')}</label>
          <input
            className="input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('stamp.textPlaceholder')}
            autoFocus
          />
        </div>
      ) : null}

      <div className="field">
        <label>{t('stamp.fontSize')}</label>
        <input
          className="input"
          type="number"
          min={6}
          max={200}
          value={fontSize}
          onChange={(e) => setFontSize(Number(e.target.value))}
        />
      </div>

      {kind === 'pageNumbers' ? (
        <div className="field">
          <label>{t('stamp.margin')}</label>
          <input
            className="input"
            type="number"
            min={4}
            max={200}
            value={margin}
            onChange={(e) => setMargin(Number(e.target.value))}
          />
        </div>
      ) : (
        <div className="field">
          <label>{t('stamp.opacity')}</label>
          <input
            className="input"
            type="number"
            min={5}
            max={100}
            value={Math.round(opacity * 100)}
            onChange={(e) => setOpacity(Number(e.target.value) / 100)}
          />
        </div>
      )}

      {error ? (
        <p className="hint" style={{ color: 'var(--danger)' }}>
          {error}
        </p>
      ) : null}
    </ToolPanel>
  );
}
