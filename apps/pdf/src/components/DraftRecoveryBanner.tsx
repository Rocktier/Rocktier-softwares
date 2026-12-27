import { useI18n, useT } from '../i18n';

interface DraftRecoveryBannerProps {
  savedAt: number;
  annotationCount: number;
  redactionCount: number;
  busy: boolean;
  onRestore: () => void;
  onDiscard: () => void;
}

function formatDraftTime(ms: number, lang: string): string {
  try {
    return new Date(ms).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return new Date(ms).toLocaleString();
  }
}

/**
 * Shown when opening a document that has a newer local draft from an
 * interrupted session. Recovery is always explicit: restoring only replays
 * annotations into the in-memory document (still unsaved), and discarding only
 * removes the local draft — the PDF on disk is never touched either way.
 */
export function DraftRecoveryBanner({
  savedAt,
  annotationCount,
  redactionCount,
  busy,
  onRestore,
  onDiscard,
}: DraftRecoveryBannerProps) {
  const t = useT();
  const { lang } = useI18n();
  return (
    <div className="draft-recovery" role="alert" aria-live="assertive">
      <div className="draft-recovery-text">
        <strong>{t('draft.title')}</strong>
        <span>
          {t('draft.body', {
            time: formatDraftTime(savedAt, lang),
            annotations: annotationCount,
            redactions: redactionCount,
          })}
        </span>
      </div>
      <div className="draft-recovery-actions">
        <button type="button" className="btn" onClick={onDiscard} disabled={busy}>
          {t('draft.discard')}
        </button>
        <button type="button" className="btn btn-primary" onClick={onRestore} disabled={busy}>
          {t('draft.restore')}
        </button>
      </div>
    </div>
  );
}
