import type { Lang } from "../i18n";
import type { LicenseInfo, SessionInfo } from "../types";
import { DELIMITERS, ENCODINGS, delimiterLabel, formatBytes, formatCount } from "../lib/table-utils";
import { licenseState } from "../family-core";

interface ToolbarProps {
  lang: Lang;
  session: SessionInfo;
  encodingChoice: string;
  delimiterChoice: string;
  findOpen: boolean;
  busy: boolean;
  onOpen: () => void;
  onEncodingChange: (value: string) => void;
  onDelimiterChange: (value: string) => void;
  onToggleFind: () => void;
  onExport: () => void;
}

export function Toolbar({
  lang,
  session,
  encodingChoice,
  delimiterChoice,
  findOpen,
  busy,
  onOpen,
  onEncodingChange,
  onDelimiterChange,
  onToggleFind,
  onExport,
}: ToolbarProps) {
  const zh = lang === "zh";
  return (
    <div className="t-toolbar">
      <div className="t-toolbar-group">
        <button type="button" className="t-btn" onClick={onOpen} disabled={busy}>
          {zh ? "打开…" : "Open…"}
        </button>
        <label className="t-select-wrap">
          <span className="t-select-label">{zh ? "编码" : "Encoding"}</span>
          <select
            className="t-select"
            value={encodingChoice}
            disabled={session.isSample || busy}
            onChange={(e) => onEncodingChange(e.target.value)}
          >
            {ENCODINGS.map((enc) => (
              <option key={enc.value} value={enc.value}>
                {enc.label}
              </option>
            ))}
          </select>
        </label>
        <label className="t-select-wrap">
          <span className="t-select-label">{zh ? "分隔符" : "Delimiter"}</span>
          <select
            className="t-select"
            value={delimiterChoice}
            disabled={session.isSample || busy}
            onChange={(e) => onDelimiterChange(e.target.value)}
          >
            <option value="auto">{zh ? "自动识别" : "Auto-detect"}</option>
            {DELIMITERS.map((d) => (
              <option key={d.value} value={d.value}>
                {zh ? d.labelZh : d.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="t-toolbar-group">
        <button
          type="button"
          className={`t-btn${findOpen ? " t-btn-active" : ""}`}
          onClick={onToggleFind}
          aria-pressed={findOpen}
        >
          {zh ? "查找" : "Find"}
        </button>
        <button type="button" className="t-btn t-primary" onClick={onExport} disabled={busy}>
          {zh ? "导出…" : "Export…"}
        </button>
      </div>
    </div>
  );
}

interface StatusBarProps {
  lang: Lang;
  session: SessionInfo | null;
  indexing: boolean;
  progressPercent: number;
  license: LicenseInfo | null;
  onUpgrade: () => void;
}

export function StatusBar({ lang, session, indexing, progressPercent, license, onUpgrade }: StatusBarProps) {
  const zh = lang === "zh";
  if (!session) {
    return (
      <div className="t-statusbar">
        <span className="t-status-item">{zh ? "Rocktier Table · 100% 离线" : "Rocktier Table · 100% offline"}</span>
      </div>
    );
  }
  const licenseLabel = (() => {
    const state = licenseState(license);
    switch (state) {
      case "licensedFamily":
        return zh ? "全家桶已激活" : "Family licensed";
      case "licensed":
        return zh ? "已激活" : "Licensed";
      case "expired":
        return zh ? "试用已结束" : "Trial ended";
      case "trial":
        return zh ? `试用中 · 剩 ${license?.daysLeft ?? 0} 天` : `Trial · ${license?.daysLeft ?? 0} day(s) left`;
      default:
        return zh ? "检查许可…" : "Checking license…";
    }
  })();
  const showLicense = !license || license.channel !== "store";
  const rowsLabel = formatCount(session.totalRows) + (session.complete ? "" : "+");
  return (
    <div className="t-statusbar">
      <span className="t-status-item t-status-name" title={session.path ?? session.name}>
        {session.name}
      </span>
      <span className="t-status-sep">·</span>
      <span className="t-status-item">{formatBytes(session.size)}</span>
      <span className="t-status-sep">·</span>
      <span className="t-status-item t-status-num">
        {rowsLabel} × {session.columns}
      </span>
      <span className="t-status-sep">·</span>
      <span className="t-status-item">{session.encoding}</span>
      <span className="t-status-sep">·</span>
      <span className="t-status-item">{delimiterLabel(session.delimiter)}</span>
      {session.warnings > 0 && (
        <>
          <span className="t-status-sep">·</span>
          <span className="t-status-item t-status-warn">
            {zh ? `${formatCount(session.warnings)} 行字段数不一致` : `${formatCount(session.warnings)} irregular row(s)`}
          </span>
        </>
      )}
      <span className="t-status-spacer" />
      {indexing && (
        <span className="t-status-item t-status-index">
          <span className="t-progress-track" aria-hidden="true">
            <span className="t-progress-fill" style={{ width: `${progressPercent}%` }} />
          </span>
          <span className="t-status-num">{zh ? `索引中 ${progressPercent}%` : `Indexing ${progressPercent}%`}</span>
        </span>
      )}
      {!indexing && session.capped && !session.fullAccess && (
        <button type="button" className="t-status-upgrade" onClick={onUpgrade}>
          {zh ? "免费预览：前 10,000 行 · 解锁全部" : "Free preview: first 10,000 rows · Unlock all"}
        </button>
      )}
      {showLicense && (
        <button type="button" className="t-status-license" onClick={onUpgrade}>
          {licenseLabel}
        </button>
      )}
    </div>
  );
}
