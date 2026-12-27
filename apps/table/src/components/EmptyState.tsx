import type { Lang } from "../i18n";

interface EmptyStateProps {
  lang: Lang;
  busy: boolean;
  onOpen: () => void;
  onSample: () => void;
}

export function EmptyState({ lang, busy, onOpen, onSample }: EmptyStateProps) {
  const zh = lang === "zh";
  return (
    <div className="t-empty" data-testid="empty-state">
      <div className="t-empty-card">
        <div className="t-empty-icon" aria-hidden="true">
          <svg width="36" height="36" viewBox="0 0 36 36" fill="none">
            <rect x="4" y="6" width="28" height="24" rx="5" stroke="currentColor" strokeWidth="1.6" />
            <path d="M4 13h28" stroke="currentColor" strokeWidth="1.6" />
            <path d="M13 13v17M22 13v17" stroke="currentColor" strokeWidth="1.2" opacity="0.55" />
            <path d="M4 20h28" stroke="currentColor" strokeWidth="1.2" opacity="0.55" />
          </svg>
        </div>
        <h1>{zh ? "打开一张大表，立刻查看" : "Open a big table and see it instantly"}</h1>
        <p className="t-empty-sub">
          {zh
            ? "CSV / TSV 秒开，全程离线，不上传任何数据。免费预览前 10,000 行。"
            : "CSV / TSV opens instantly, fully offline — nothing is uploaded. Free preview of the first 10,000 rows."}
        </p>
        <div className="t-empty-actions">
          <button type="button" className="t-btn t-primary" onClick={onOpen} disabled={busy}>
            {zh ? "打开文件…" : "Open File…"}
          </button>
          <button type="button" className="t-btn" onClick={onSample} disabled={busy}>
            {zh ? "试用样例（100,000 行）" : "Try Sample (100,000 rows)"}
          </button>
        </div>
        <p className="t-empty-hint">
          {zh
            ? "也可以把 CSV / TSV 拖进窗口；.xlsx / .xls 拖入即调用本地 Sheet Rescue 修复"
            : "Or drag and drop a CSV / TSV; drop .xlsx / .xls to run local Sheet Rescue"}
        </p>
      </div>
    </div>
  );
}
