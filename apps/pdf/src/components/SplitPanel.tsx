import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import { splitCuts } from '../services/toolPreview';
import type { PreviewSpec } from '../services/toolPreview';
import { pickDirectory } from '../services/engine';
import type { SplitMode } from '../types';
import { ToolActions, ToolPanel } from './ToolPanel';

interface SplitPanelProps {
  pageCount: number;
  onClose: () => void;
  onRun: (outputDir: string, mode: SplitMode) => Promise<string[]>;
  onPreview: (spec: PreviewSpec | null) => void;
}

type ModeKind = SplitMode['kind'];

/**
 * 拆文档。切点原来只能凭「每 2 页」这类描述想象，现在主画布在每一刀的位置画线，
 * 线画在 `pdf.rs::parse_ranges` 真正会切开的那页之后 —— 虚线与产物一一对应。
 * 区间写法解析失败时**不画线**（而不是画一条错的线），并保留执行按钮。
 */
export function SplitPanel({ pageCount, onClose, onRun, onPreview }: SplitPanelProps) {
  const t = useT();
  const [kind, setKind] = useState<ModeKind>('everyPage');
  const [n, setN] = useState('2');
  const [ranges, setRanges] = useState('');
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildMode = (): SplitMode => {
    if (kind === 'everyN') return { kind: 'everyN', n: Math.max(1, parseInt(n, 10) || 1) };
    if (kind === 'ranges') return { kind: 'ranges', ranges };
    return { kind: 'everyPage' };
  };

  const mode = buildMode();
  const cuts = splitCuts(pageCount, mode);

  // 依赖只放原始值：`cuts` 每次渲染都是新数组，直接当依赖会让父组件无限重渲染。
  useEffect(() => {
    const next = splitCuts(pageCount, buildMode());
    onPreview(next ? { kind: 'split', cuts: next } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, n, ranges, pageCount, onPreview]);

  useEffect(() => () => onPreview(null), [onPreview]);

  const chooseOutput = async () => {
    const dir = await pickDirectory();
    if (dir) setOutput(dir);
  };

  const run = async () => {
    if (!output) {
      setError(t('split.needOutput'));
      return;
    }
    setBusy(true);
    setError(null);
    const paths = await onRun(output, buildMode());
    setBusy(false);
    if (paths.length > 0) onClose();
    else setError(t('split.failed'));
  };

  return (
    <ToolPanel
      title={t('split.title')}
      scope={t('split.scope', { count: pageCount })}
      onClose={onClose}
      footer={
        <ToolActions
          onCancel={onClose}
          onRun={run}
          runLabel={t('split.run')}
          cancelLabel={t('split.cancel')}
          busy={busy}
        />
      }
    >
      <div className="field">
        <label>{t('split.mode')}</label>
        <div className="row">
          <button
            type="button"
            className={`btn btn-sm${kind === 'everyPage' ? ' btn-primary' : ''}`}
            onClick={() => setKind('everyPage')}
          >
            {t('split.everyPage')}
          </button>
          <button
            type="button"
            className={`btn btn-sm${kind === 'everyN' ? ' btn-primary' : ''}`}
            onClick={() => setKind('everyN')}
          >
            {t('split.everyN')}
          </button>
          <button
            type="button"
            className={`btn btn-sm${kind === 'ranges' ? ' btn-primary' : ''}`}
            onClick={() => setKind('ranges')}
          >
            {t('split.ranges')}
          </button>
        </div>
      </div>

      {kind === 'everyN' ? (
        <div className="field">
          <label>{t('split.nPages')}</label>
          <input
            className="input"
            value={n}
            onChange={(e) => setN(e.target.value.replace(/[^\d]/g, ''))}
            inputMode="numeric"
          />
        </div>
      ) : null}

      {kind === 'ranges' ? (
        <div className="field">
          <label>{t('split.ranges')}</label>
          <input
            className="input"
            value={ranges}
            onChange={(e) => setRanges(e.target.value)}
            placeholder={t('split.rangesPlaceholder')}
          />
          <p className="hint">1 – {pageCount}</p>
        </div>
      ) : null}

      {/* 切点解析不出来时如实说「看不到线」，而不是默默少画几条。 */}
      <p className="hint">
        {cuts ? t('split.parts', { count: cuts.length + 1 }) : t('split.noPreview')}
      </p>

      <div className="field">
        <label>{t('split.output')}</label>
        <div className="row">
          <input
            className="input"
            style={{ flex: 1 }}
            value={output}
            readOnly
            placeholder="…"
            onClick={chooseOutput}
          />
          <button type="button" className="btn" onClick={chooseOutput} disabled={busy}>
            {t('split.choose')}
          </button>
        </div>
      </div>

      {error ? <p className="hint" style={{ color: 'var(--danger)' }}>{error}</p> : null}
    </ToolPanel>
  );
}
