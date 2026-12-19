import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import { splitCuts } from '../services/toolPreview';
import type { PreviewSpec } from '../services/toolPreview';
import { pickDirectory } from '../services/engine';
import type { PathResult, SplitMode } from '../types';
import { ResultSummary } from './ResultSummary';
import { ToolActions, ToolPanel } from './ToolPanel';

interface SplitPanelProps {
  pageCount: number;
  /** 当前文档的字节数，用来给「拆完一共多大」的对比当基线。 */
  sourceBytes: number;
  onClose: () => void;
  onRun: (outputDir: string, mode: SplitMode) => Promise<PathResult[]>;
  /** 把某个产物装进当前窗口继续编辑。 */
  onOpenResult: (path: string) => void;
  onPreview: (spec: PreviewSpec | null) => void;
}

type ModeKind = SplitMode['kind'];

/**
 * 拆文档。切点原来只能凭「每 2 页」这类描述想象，现在主画布在每一刀的位置画线，
 * 线画在 `pdf.rs::parse_ranges` 真正会切开的那页之后 —— 虚线与产物一一对应。
 * 区间写法解析失败时**不画线**（而不是画一条错的线），并保留执行按钮。
 *
 * 拆完不关面板：结果条上的「在这里打开第 1 个文件」就是下一步，
 * 关掉面板等于把用户扔回原文件。
 */
export function SplitPanel({
  pageCount,
  sourceBytes,
  onClose,
  onRun,
  onOpenResult,
  onPreview,
}: SplitPanelProps) {
  const t = useT();
  const [kind, setKind] = useState<ModeKind>('everyPage');
  const [n, setN] = useState('2');
  const [ranges, setRanges] = useState('');
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [parts, setParts] = useState<PathResult[] | null>(null);

  const buildMode = (): SplitMode => {
    if (kind === 'everyN') return { kind: 'everyN', n: Math.max(1, parseInt(n, 10) || 1) };
    if (kind === 'ranges') return { kind: 'ranges', ranges };
    return { kind: 'everyPage' };
  };

  const mode = buildMode();
  const cuts = splitCuts(pageCount, mode);

  // 依赖只放原始值：`cuts` 每次渲染都是新数组，直接当依赖会让父组件无限重渲染。
  // 参数一变就丢掉上一次的结果条 —— 留着它等于用旧数字描述新配置。
  useEffect(() => {
    setParts(null);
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
    const results = await onRun(output, buildMode());
    setBusy(false);
    if (results.length === 0) setError(t('split.failed'));
    else setParts(results);
  };

  const totalBytes = parts?.reduce((sum, p) => sum + p.size, 0) ?? 0;

  return (
    <ToolPanel
      title={t('split.title')}
      scope={t('split.scope', { count: pageCount })}
      onClose={onClose}
      footer={
        parts ? (
          <button type="button" className="btn" onClick={onClose}>
            {t('result.done')}
          </button>
        ) : (
          <ToolActions
            onCancel={onClose}
            onRun={run}
            runLabel={t('split.run')}
            cancelLabel={t('split.cancel')}
            busy={busy}
          />
        )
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

      {parts ? (
        <ResultSummary
          before={sourceBytes}
          after={totalBytes}
          fileCount={parts.length}
          onOpen={() => onOpenResult(parts[0].path)}
          openLabel={t('split.openFirst')}
        />
      ) : null}

      {error ? <p className="hint" style={{ color: 'var(--danger)' }}>{error}</p> : null}
    </ToolPanel>
  );
}
