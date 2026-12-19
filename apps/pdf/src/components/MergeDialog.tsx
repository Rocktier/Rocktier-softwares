import { useState } from 'react';
import { useT } from '../i18n';
import { fileStem, pickPdfs, pickSavePath } from '../services/engine';
import type { MergeResult } from '../types';
import { ResultSummary } from './ResultSummary';
import { IconPlus, IconTrash } from './Logo';
import { Modal } from './Modal';

/** 合并的两种结局分开给：失败要能看见原因，成功要带得上体积对比的数字。 */
export interface MergeRunResult {
  error: string | null;
  result?: MergeResult;
}

interface MergeDialogProps {
  onClose: () => void;
  onRun: (paths: string[], outputPath: string) => Promise<MergeRunResult>;
  /** 把合并结果装进当前窗口继续编辑。 */
  onOpenResult: (path: string) => void;
}

export function MergeDialog({ onClose, onRun, onOpenResult }: MergeDialogProps) {
  const t = useT();
  const [files, setFiles] = useState<string[]>([]);
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<MergeResult | null>(null);

  const add = async () => {
    const picked = await pickPdfs();
    if (picked.length === 0) return;
    setFiles((prev) => [...prev, ...picked]);
    setError(null);
    // 清单一改，上一次合并的数字就不再代表眼前这份配置。
    setDone(null);
  };

  const remove = (index: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
    setDone(null);
  };

  const chooseOutput = async () => {
    const name = files.length > 0 ? `${fileStem(files[0])}-merged.pdf` : 'merged.pdf';
    const path = await pickSavePath(name, files[0]);
    if (path) setOutput(path);
  };

  const run = async () => {
    if (files.length < 2) {
      setError(t('merge.needTwo'));
      return;
    }
    if (!output) {
      setError(t('merge.needOutput'));
      return;
    }
    setBusy(true);
    setError(null);
    const { error: failure, result } = await onRun(files, output);
    setBusy(false);
    if (failure) setError(failure);
    else if (result) setDone(result);
    else setError(t('merge.failed'));
  };

  return (
    <Modal
      title={t('merge.title')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {done ? t('result.done') : t('merge.cancel')}
          </button>
          {done ? null : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void run()}
              disabled={busy || files.length < 2}
            >
              {busy ? <span className="spinner" /> : null}
              {t('merge.run')}
            </button>
          )}
        </>
      }
    >
      {files.length === 0 ? (
        <p className="hint">{t('merge.empty')}</p>
      ) : (
        files.map((path, index) => (
          <div className="file-row" key={`${path}-${index}`}>
            <span className="name">{fileStem(path)}.pdf</span>
            <button
              type="button"
              className="btn btn-icon btn-sm"
              onClick={() => remove(index)}
              aria-label="Remove"
            >
              <IconTrash size={14} />
            </button>
          </div>
        ))
      )}

      <button type="button" className="btn" onClick={() => void add()} disabled={busy}>
        <IconPlus />
        {t('merge.add')}
      </button>

      <div className="field">
        <label>{t('merge.output')}</label>
        <div className="row">
          <input
            className="input"
            style={{ flex: 1 }}
            value={output}
            readOnly
            placeholder="…"
            onClick={chooseOutput}
          />
          <button type="button" className="btn" onClick={() => void chooseOutput()} disabled={busy}>
            {t('split.choose')}
          </button>
        </div>
      </div>

      {/* 合并的「前」是所有输入的字节总和，由后端在读取途中顺手统计（MergeResult）。 */}
      {done ? (
        <ResultSummary before={done.sourceBytes} after={done.size} onOpen={() => onOpenResult(done.path)} />
      ) : null}

      {error ? <p className="hint" style={{ color: 'var(--danger)' }}>{error}</p> : null}
      <p className="hint">{t('merge.hint')}</p>
    </Modal>
  );
}
