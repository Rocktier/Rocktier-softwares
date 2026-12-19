import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import { onCompressProgress, pickSavePath, type CompressProgress } from '../services/engine';
import type { PathResult } from '../types';
import { ResultSummary } from './ResultSummary';
import { Modal } from './Modal';

export type CompressProfile = 'web' | 'balanced' | 'archive';

const PROFILE_IDS: CompressProfile[] = ['web', 'balanced', 'archive'];

/** 压缩的两种结局分开给：错误原文要能在对话框里看见，产物字节数要能拿来对比。 */
export interface CompressRunResult {
  /** 成功为 null；失败是底层错误原文（不能用笼统文案把它吞掉）。 */
  error: string | null;
  result?: PathResult;
}

interface CompressDialogProps {
  defaultName: string;
  sourcePath?: string;
  /** 原件体积，压缩前后对比的基线。 */
  sourceBytes: number;
  onClose: () => void;
  onRun: (profile: CompressProfile, output: string) => Promise<CompressRunResult>;
  /** 把压缩结果装进当前窗口继续编辑。 */
  onOpenResult: (path: string) => void;
}

/**
 * 压缩到一份副本。输出路径由用户先选并展示出来——压缩是有损操作，用户应当
 * 清楚自己将得到哪个新文件，而不是事后怀疑原件有没有被动过。
 * 跑完也不自动关窗：省了多少、以及「打开结果继续编辑」都留在这个面板里，
 * 关窗等于把这一趟的结论扔了。
 *
 * 进度分两段，因为两段的可观测程度不同：
 * - qpdf 结构优化：它不输出任何进度，所以这一段只能是**不定**进度条；
 * - 图像重压：这段是我们的循环，知道总数，所以给**确定**进度与 "已完成/总数"。
 * 不去合成一个跨两段的百分比 —— 那需要编数字。
 */
export function CompressDialog({
  defaultName,
  sourcePath,
  sourceBytes,
  onClose,
  onRun,
  onOpenResult,
}: CompressDialogProps) {
  const t = useT();
  const [profile, setProfile] = useState<CompressProfile>('balanced');
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<CompressProgress | null>(null);
  const [finished, setFinished] = useState<PathResult | null>(null);

  // 只在对话框存活期间监听；关闭即解绑（与 App.tsx 订阅菜单事件同一写法，
  // 包括"卸载后才拿到 unlisten"的那一步）。
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void onCompressProgress((p) => setProgress(p)).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const chooseOutput = async () => {
    const path = await pickSavePath(defaultName, sourcePath);
    // 换了输出位置，上一次的结果数字就与当前配置无关了。
    if (path) {
      setOutput(path);
      setFinished(null);
    }
  };

  const run = async () => {
    if (!output) {
      setError(t('compress.needOutput'));
      return;
    }
    setBusy(true);
    setError(null);
    setProgress(null);
    const { error: failure, result } = await onRun(profile, output);
    setBusy(false);
    setProgress(null);
    if (failure) {
      // 失败时显示底层真实原因。只说「压缩失败」会让用户和排查都无路可走。
      setError(failure);
    } else if (result) {
      setFinished(result);
    } else {
      setError(t('compress.failed'));
    }
  };

  const total = progress?.total ?? 0;
  const done = progress?.done ?? 0;
  const stage = progress?.stage ?? 'optimize';

  // 运行中的关窗一律忽略（按钮、遮罩、Esc 同路）——中途离开会留下一份
  // 半途状态；要取消只能等这一趟跑完。后台引擎并不支持真取消，因此这里
  // 不给"取消"假承诺。
  const requestClose = () => {
    if (!busy) onClose();
  };

  return (
    <Modal
      title={t('compress.title')}
      onClose={requestClose}
      footer={
        <>
          <button type="button" className="btn" onClick={requestClose} disabled={busy}>
            {finished ? t('result.done') : t('compress.cancel')}
          </button>
          {finished ? null : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void run()}
              disabled={busy || !output}
            >
              {busy ? t('compress.busy') : t('compress.run')}
            </button>
          )}
        </>
      }
    >
      <div className="field">
        {PROFILE_IDS.map((id) => (
          <label key={id} className="row">
            <input
              type="radio"
              name="compress-profile"
              checked={profile === id}
              onChange={() => {
                setProfile(id);
                setFinished(null);
              }}
              disabled={busy}
            />
            <span>
              <strong>{t(`compress.profiles.${id}.label`)}</strong>
              <br />
              <small>{t(`compress.profiles.${id}.desc`)}</small>
            </span>
          </label>
        ))}
      </div>

      <div className="field">
        <button type="button" onClick={() => void chooseOutput()} disabled={busy}>
          {t('compress.choose')}
        </button>
        {output ? <code>{output}</code> : <small>{t('compress.noDestination')}</small>}
      </div>

      {/* 压缩成功后不自动关窗：结论（省了多少）和下一步（接着编辑）都在这条上。 */}
      {finished ? (
        <ResultSummary
          before={sourceBytes}
          after={finished.size}
          onOpen={() => onOpenResult(finished.path)}
        />
      ) : null}

      {busy ? (
        <div className="field" aria-live="polite">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span>{t(`compress.stages.${stage}`)}</span>
            {total > 0 ? (
              <span className="mono muted">
                {done}/{total}
              </span>
            ) : null}
          </div>
          {total > 0 ? (
            <progress max={total} value={done} style={{ width: '100%' }} />
          ) : (
            <progress style={{ width: '100%' }} />
          )}
        </div>
      ) : null}

      {error ? <p className="error">{error}</p> : null}
      <p>
        <small>{t('compress.note')}</small>
      </p>
    </Modal>
  );
}
