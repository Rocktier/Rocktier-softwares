import { useEffect, useRef, useState } from "react";
import type { Lang } from "../i18n";
import type { LicenseInfo, SessionInfo, ViewStatus } from "../types";
import { DELIMITERS, ENCODINGS, delimiterLabel, formatBytes, formatCount } from "../lib/table-utils";
import { licenseState } from "../family-core";
import { TSelect } from "./TSelect";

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
  onSheetChange?: (sheet: string) => void;
  filterCount?: number;
  filterOpen?: boolean;
  onToggleFilter?: () => void;
  columnsOpen?: boolean;
  onToggleColumns?: () => void;
  hiddenCount?: number;
  frozenCols?: number;
  onOpenMergeSplit?: () => void;
  onOpenDiff?: () => void;
  onOpenNormalize?: () => void;
  onOpenRescue?: () => void;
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
  onSheetChange,
  filterCount = 0,
  filterOpen = false,
  onToggleFilter,
  columnsOpen = false,
  onToggleColumns,
  hiddenCount = 0,
  frozenCols = 0,
  onOpenMergeSplit,
  onOpenDiff,
  onOpenNormalize,
  onOpenRescue,
}: ToolbarProps) {
  const zh = lang === "zh";
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!toolsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) setToolsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setToolsOpen(false);
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [toolsOpen]);

  const multiSheet = session.sheets.length > 1;
  return (
    <div className="t-toolbar">
      <div className="t-toolbar-group">
        <button type="button" className="t-btn" onClick={onOpen} disabled={busy}>
          {zh ? "打开…" : "Open…"}
        </button>
        {multiSheet && (
          <div className="t-select-wrap">
            <span className="t-select-label">{zh ? "工作表" : "Sheet"}</span>
            <TSelect
              value={session.activeSheet}
              disabled={busy}
              onChange={(v) => onSheetChange?.(v)}
              ariaLabel={zh ? "切换工作表" : "Switch sheet"}
              options={session.sheets.map((name) => ({ value: name, label: name }))}
            />
          </div>
        )}
        {session.sheets.length === 0 && (
          <>
            <div className="t-select-wrap">
              <span className="t-select-label">{zh ? "编码" : "Encoding"}</span>
              <TSelect
                value={encodingChoice}
                disabled={session.isSample || busy}
                onChange={onEncodingChange}
                options={ENCODINGS.map((enc) => ({ value: enc.value, label: enc.label }))}
              />
            </div>
            <div className="t-select-wrap">
              <span className="t-select-label">{zh ? "分隔符" : "Delimiter"}</span>
              <TSelect
                value={delimiterChoice}
                disabled={session.isSample || busy}
                onChange={onDelimiterChange}
                options={[
                  { value: "auto", label: zh ? "自动识别" : "Auto-detect" },
                  ...DELIMITERS.map((d) => ({ value: d.value, label: zh ? d.labelZh : d.label })),
                ]}
              />
            </div>
          </>
        )}
      </div>
      <div className="t-toolbar-group">
        <button
          type="button"
          className={`t-btn${filterOpen || filterCount > 0 ? " t-btn-active" : ""}`}
          onClick={onToggleFilter}
          aria-pressed={filterOpen}
        >
          {zh ? "筛选" : "Filter"}
          {filterCount > 0 ? <span className="t-chip-count">{filterCount}</span> : null}
        </button>
        <button
          type="button"
          className={`t-btn${columnsOpen || hiddenCount > 0 || frozenCols > 0 ? " t-btn-active" : ""}`}
          onClick={onToggleColumns}
          aria-pressed={columnsOpen}
        >
          {zh ? "列" : "Columns"}
          {hiddenCount > 0 ? <span className="t-chip-count">{hiddenCount}</span> : null}
        </button>
        <button
          type="button"
          className={`t-btn${findOpen ? " t-btn-active" : ""}`}
          onClick={onToggleFind}
          aria-pressed={findOpen}
        >
          {zh ? "查找" : "Find"}
        </button>
        <div className="t-tools-root" ref={toolsRef}>
          <button
            type="button"
            className={`t-btn${toolsOpen ? " t-btn-active" : ""}`}
            onClick={() => setToolsOpen((v) => !v)}
            aria-haspopup="menu"
            aria-expanded={toolsOpen}
          >
            {zh ? "工具" : "Tools"} ▾
          </button>
          {toolsOpen && (
            <div className="t-tools-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                className="t-tools-item"
                onClick={() => {
                  setToolsOpen(false);
                  onOpenMergeSplit?.();
                }}
              >
                {zh ? "合并 / 拆表…" : "Merge / Split…"}
              </button>
              <button
                type="button"
                role="menuitem"
                className="t-tools-item"
                onClick={() => {
                  setToolsOpen(false);
                  onOpenDiff?.();
                }}
              >
                {zh ? "双表差异比对…" : "Compare tables…"}
              </button>
              <button
                type="button"
                role="menuitem"
                className="t-tools-item"
                disabled={!/\.xlsx$/i.test(session.path ?? "")}
                onClick={() => {
                  setToolsOpen(false);
                  onOpenNormalize?.();
                }}
              >
                {zh ? "把格式变成数据…" : "Turn formatting into data…"}
              </button>
              <button
                type="button"
                role="menuitem"
                className="t-tools-item"
                disabled={!session.path}
                onClick={() => {
                  setToolsOpen(false);
                  onOpenRescue?.();
                }}
              >
                {zh ? "Sheet Rescue 修复…" : "Sheet Rescue…"}
              </button>
            </div>
          )}
        </div>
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
  viewStatus?: ViewStatus | null;
  canResetView?: boolean;
  onResetView?: () => void;
}

export function StatusBar({
  lang,
  session,
  indexing,
  progressPercent,
  license,
  onUpgrade,
  viewStatus = null,
  canResetView = false,
  onResetView,
}: StatusBarProps) {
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
  const matched = viewStatus?.active ? viewStatus.matchedRows : session.totalRows;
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
      {(viewStatus?.active || viewStatus?.building) && (
        <>
          <span className="t-status-sep">·</span>
          <span className="t-status-item t-status-num t-status-view">
            {viewStatus?.building
              ? zh ? "筛选中…" : "Filtering…"
              : zh
                ? `显示 ${formatCount(matched)} / ${formatCount(session.totalRows)} 行`
                : `Showing ${formatCount(matched)} / ${formatCount(session.totalRows)} rows`}
          </span>
        </>
      )}
      {canResetView && (
        <button type="button" className="t-status-reset" onClick={onResetView}>
          {zh ? "重置视图" : "Reset View"}
        </button>
      )}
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
