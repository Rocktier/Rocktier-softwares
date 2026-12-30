import { useEffect, useMemo, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import type { Lang } from "../i18n";
import type {
  ColumnFilter,
  ColumnOverride,
  ColumnType,
  ExportFormat,
  ExportResult,
  FilterOp,
  SessionInfo,
  ViewTransform,
  XlsxPlan,
} from "../types";
import * as api from "../services/api";
import { describeError } from "../lib/errors";
import {
  canExportScope,
  computeVisibleColumns,
  defaultExportName,
  formatCount,
  formatFilterSummary,
  xlsxVolumeCount,
} from "../lib/table-utils";
import { TSelect } from "./TSelect";

interface ExportDialogProps {
  lang: Lang;
  session: SessionInfo;
  view?: ViewTransform | null;
  viewActive?: boolean;
  onClose: () => void;
  onExported: (result: ExportResult) => void;
  onNeedLicense: () => void;
}

const REASON_LABELS: Record<string, { zh: string; en: string }> = {
  LEADING_ZERO: { zh: "前导零编号", en: "Leading-zero code" },
  LONG_DIGITS: { zh: "16 位以上长数字", en: "16+ digit number" },
  DATE_OR_SCIENTIFIC: { zh: "日期/科学计数样式", en: "Date/scientific-like" },
  USER_TEXT: { zh: "手动设为文本", en: "Manual text" },
};

function reasonLabel(code: string, zh: boolean): string {
  const entry = REASON_LABELS[code];
  if (!entry) return code;
  return zh ? entry.zh : entry.en;
}

export function ExportDialog({ lang, session, view = null, viewActive = false, onClose, onExported, onNeedLicense }: ExportDialogProps) {
  const zh = lang === "zh";
  const [scope, setScope] = useState<"preview" | "all">("preview");
  const [applyView, setApplyView] = useState(true);
  const [format, setFormat] = useState<ExportFormat>(() => (session.delimiter === "\t" ? "tsv" : "csv"));
  const [header, setHeader] = useState(true);
  const [formulaGuard, setFormulaGuard] = useState(true);
  const [overrides, setOverrides] = useState<Record<number, ColumnType>>({});
  const [filterColumn, setFilterColumn] = useState(-1);
  const [filterOp, setFilterOp] = useState<FilterOp>("contains");
  const [filterValue, setFilterValue] = useState("");
  const [dedupeColumn, setDedupeColumn] = useState(-1);
  const [plan, setPlan] = useState<XlsxPlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [precisionAck, setPrecisionAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isXlsx = format === "xlsx";
  const outDelim: "," | "\t" = format === "tsv" ? "\t" : ",";
  const canAll = canExportScope("all", session.fullAccess) && !session.capped;
  const allReady = session.complete;
  const effectiveScope: "preview" | "all" = scope === "all" && canAll && allReady ? "all" : "preview";

  const syncView = applyView && viewActive && view !== null;
  const viewForExport = syncView ? view : null;

  const columns = useMemo(() => {
    if (syncView && view) {
      const visible = computeVisibleColumns(session.columns, view.hiddenCols, view.colOrder);
      return visible.map((orig, idx) => ({
        index: idx,
        name: session.header[orig] || (zh ? `列 ${orig + 1}` : `Column ${orig + 1}`),
      }));
    }
    return Array.from({ length: Math.max(1, session.columns) }, (_, c) => ({
      index: c,
      name: session.header[c] || (zh ? `列 ${c + 1}` : `Column ${c + 1}`),
    }));
  }, [session.columns, session.header, zh, syncView, view]);

  useEffect(() => {
    setFilterColumn(-1);
    setFilterValue("");
    setDedupeColumn(-1);
    setOverrides({});
  }, [applyView]);

  const cleanFilter = useMemo<ColumnFilter | null>(() => {
    if (filterColumn < 0) return null;
    return {
      column: filterColumn,
      op: filterOp,
      value: filterOp === "nonempty" ? "" : filterValue,
    };
  }, [filterColumn, filterOp, filterValue]);
  const dedupeTarget = dedupeColumn >= 0 ? dedupeColumn : null;
  const cleanActive = cleanFilter !== null || dedupeTarget !== null;

  const overrideList = useMemo<ColumnOverride[]>(() => {
    const list: ColumnOverride[] = [];
    for (const [key, kind] of Object.entries(overrides)) {
      if (kind === "auto") continue;
      const column = Number(key);
      if (Number.isInteger(column)) list.push({ column, kind });
    }
    list.sort((a, b) => a.column - b.column);
    return list;
  }, [overrides]);

  useEffect(() => {
    if (!isXlsx) {
      setPlan(null);
      setPlanLoading(false);
      setPlanError(null);
      return;
    }
    let cancelled = false;
    setPlanLoading(true);
    setPlanError(null);
    api
      .planXlsxExport(effectiveScope, overrideList, viewForExport)
      .then((next) => {
        if (!cancelled) setPlan(next);
      })
      .catch((err) => {
        if (!cancelled) {
          setPlan(null);
          setPlanError(describeError(err, lang));
        }
      })
      .finally(() => {
        if (!cancelled) setPlanLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isXlsx, effectiveScope, overrideList, lang, viewForExport]);

  const precisionRiskColumns = useMemo(() => {
    if (!plan) return [];
    return plan.columns.filter((col) => col.precisionRisk && overrides[col.index] === "number");
  }, [plan, overrides]);
  const needsPrecisionAck = precisionRiskColumns.length > 0;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const setColumnOverride = (column: number, kind: ColumnType) => {
    setPrecisionAck(false);
    setOverrides((prev) => {
      const next = { ...prev };
      if (kind === "auto") delete next[column];
      else next[column] = kind;
      return next;
    });
  };

  const volumes = isXlsx ? xlsxVolumeCount(effectiveScope === "all" ? session.totalRows : session.previewLimit) : 1;
  const xlsxReady =
    !isXlsx ||
    (!planLoading && !planError && plan !== null && (!needsPrecisionAck || precisionAck));
  const scopeReady = scope !== "all" || (canAll && allReady);
  const exportEnabled = !busy && scopeReady && xlsxReady;

  const runExport = async () => {
    if (!exportEnabled) return;
    setError(null);
    let dest: string | null = null;
    try {
      const ext = isXlsx ? "xlsx" : format === "tsv" ? "tsv" : "csv";
      const filterName = isXlsx ? "Excel Workbook" : ext.toUpperCase();
      const picked = await save({
        defaultPath: defaultExportName(session.name, scope, outDelim, format),
        filters: [{ name: filterName, extensions: [ext] }],
      });
      dest = typeof picked === "string" ? picked : null;
    } catch (e) {
      setError(describeError(e, lang));
      return;
    }
    if (!dest) return;
    setBusy(true);
    try {
      const res = await api.exportTable(dest, {
        scope,
        format,
        delimiter: outDelim,
        header,
        formulaGuard: isXlsx ? false : formulaGuard,
        overrides: isXlsx ? overrideList : [],
        filter: cleanFilter,
        dedupeColumn: dedupeTarget,
        view: viewForExport,
      });
      onExported(res);
      onClose();
    } catch (e) {
      const raw = typeof e === "string" ? e : e instanceof Error ? e.message : String(e ?? "");
      if (raw.includes("LICENSE_EXPIRED")) onNeedLicense();
      setError(describeError(e, lang));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={() => !busy && onClose()}>
      <div className="modal export-dialog" role="dialog" aria-modal="true" aria-label={zh ? "导出" : "Export"} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{zh ? "导出表格" : "Export table"}</h2>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label={zh ? "关闭" : "Close"}>
            ✕
          </button>
        </div>

        <div className="export-section">
          <div className="export-section-title">{zh ? "范围" : "Rows"}</div>
          <label className="t-radio">
            <input type="radio" name="export-scope" checked={scope === "preview"} onChange={() => setScope("preview")} disabled={busy} />
            <span>
              <strong>{zh ? "当前预览（免费）" : "Current preview (free)"}</strong>
              <em>
                {zh
                  ? cleanActive
                    ? `前 ${formatCount(Math.min(session.previewLimit, 10000))} 行（应用筛选/去重后），免费导出`
                    : `前 ${formatCount(Math.min(session.previewLimit, 10000))} 行，按原样导出，不做清洗`
                  : cleanActive
                    ? `First ${formatCount(Math.min(session.previewLimit, 10000))} cleaned rows (filter/dedupe applied) — free`
                    : `First ${formatCount(Math.min(session.previewLimit, 10000))} rows, exactly as shown — uncleaned`}
              </em>
            </span>
          </label>
          <label className="t-radio">
            <input
              type="radio"
              name="export-scope"
              checked={scope === "all"}
              onChange={() => setScope("all")}
              disabled={busy || !canAll}
            />
            <span>
              <strong>
                {zh ? "全部行（Pro）" : "All rows (Pro)"}
                {!session.fullAccess && <span className="export-tag">{zh ? "需解锁" : "Pro"}</span>}
              </strong>
              <em>
                {session.fullAccess
                  ? zh
                    ? `当前共 ${formatCount(session.totalRows)} 行${session.complete ? "" : "，仍在建立索引…"}`
                    : `${formatCount(session.totalRows)} rows total${session.complete ? "" : " — still indexing…"}`
                  : zh
                    ? "解锁 Pro 后可导出全量数据"
                    : "Unlock Pro to export the full file"}
              </em>
            </span>
          </label>
          {!session.fullAccess && (
            <button type="button" className="link-btn export-upgrade" onClick={onNeedLicense}>
              {zh ? "了解 Pro / 激活" : "About Pro / Activate"}
            </button>
          )}
        </div>

        <div className="export-section">
          <div className="export-section-title">{zh ? "格式" : "Format"}</div>
          <div className="export-row">
            <label className="t-radio t-radio-inline">
              <input type="radio" name="export-format" checked={format === "csv"} onChange={() => setFormat("csv")} disabled={busy} />
              <span>CSV</span>
            </label>
            <label className="t-radio t-radio-inline">
              <input type="radio" name="export-format" checked={format === "tsv"} onChange={() => setFormat("tsv")} disabled={busy} />
              <span>TSV</span>
            </label>
            <label className="t-radio t-radio-inline">
              <input type="radio" name="export-format" checked={format === "xlsx"} onChange={() => setFormat("xlsx")} disabled={busy} />
              <span>Excel (.xlsx)</span>
            </label>
          </div>
        </div>

        {viewActive && view && (
          <div className="export-section">
            <div className="export-section-title">{zh ? "同步主视图" : "Current view"}</div>
            <label className="t-check">
              <input
                type="checkbox"
                checked={applyView}
                onChange={(e) => setApplyView(e.target.checked)}
                disabled={busy}
              />
              <span>
                {zh ? "应用主网格当前的筛选、排序与可见列" : "Apply the main grid's filters, sort and visible columns"}
              </span>
            </label>
            {syncView && (
              <p className="export-note">
                {zh
                  ? `筛选：${formatFilterSummary(view.filters, view.logic, true)}${view.sort ? ` · 排序：${session.header[view.sort.col] || `列 ${view.sort.col + 1}`} ${view.sort.dir === "asc" ? "升序" : "降序"}` : ""}`
                  : `Filters: ${formatFilterSummary(view.filters, view.logic, false)}${view.sort ? ` · Sort: ${session.header[view.sort.col] || `Column ${view.sort.col + 1}`} ${view.sort.dir}` : ""}`}
              </p>
            )}
          </div>
        )}

        <div className="export-section">
          <div className="export-section-title">{zh ? "按列筛选与去重" : "Filter & dedupe"}</div>
          <div className="export-filter-grid">
            <div className="export-filter-field">
              <span className="t-select-label">{zh ? "筛选列" : "Filter column"}</span>
              <TSelect
                className="export-filter-select"
                value={filterColumn}
                disabled={busy}
                onChange={(v) => setFilterColumn(Number(v))}
                options={[
                  { value: -1, label: zh ? "不筛选" : "No filter" },
                  ...columns.map((col) => ({ value: col.index, label: col.name })),
                ]}
              />
            </div>
            {filterColumn >= 0 && (
              <>
                <div className="export-filter-field">
                  <span className="t-select-label">{zh ? "条件" : "Condition"}</span>
                  <TSelect
                    className="export-filter-select"
                    value={filterOp}
                    disabled={busy}
                    onChange={(v) => setFilterOp(v as FilterOp)}
                    options={[
                      { value: "contains", label: zh ? "包含" : "Contains" },
                      { value: "equals", label: zh ? "等于" : "Equals" },
                      { value: "nonempty", label: zh ? "非空" : "Non-empty" },
                    ]}
                  />
                </div>
                {filterOp !== "nonempty" && (
                  <label className="export-filter-field">
                    <span className="t-select-label">{zh ? "值" : "Value"}</span>
                    <input
                      className="t-input export-filter-input"
                      type="text"
                      value={filterValue}
                      disabled={busy}
                      placeholder={zh ? "不区分大小写" : "Case-insensitive"}
                      onChange={(e) => setFilterValue(e.target.value)}
                    />
                  </label>
                )}
              </>
            )}
            <div className="export-filter-field">
              <span className="t-select-label">{zh ? "去重列" : "Dedupe column"}</span>
              <TSelect
                className="export-filter-select"
                value={dedupeColumn}
                disabled={busy}
                onChange={(v) => setDedupeColumn(Number(v))}
                options={[
                  { value: -1, label: zh ? "不去重" : "No dedupe" },
                  ...columns.map((col) => ({ value: col.index, label: col.name })),
                ]}
              />
            </div>
          </div>
          <p className="export-note">
            {zh
              ? "按列条件（包含/等于/非空）筛选，并按指定列保留首次出现的行；免费预览可导出前 10,000 行清洗结果，全量清洗导出需解锁 Pro。"
              : "Filter by a column condition (contains / equals / non-empty) and keep the first row per value in the dedupe column. Free preview exports the first 10,000 cleaned rows; full cleaned export requires Pro."}
          </p>
        </div>

        <div className="export-section">
          <div className="export-section-title">{zh ? "选项" : "Options"}</div>
          <label className="t-check">
            <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} disabled={busy} />
            <span>{zh ? "包含表头" : "Include header row"}</span>
          </label>
          {!isXlsx && (
            <label className="t-check">
              <input type="checkbox" checked={formulaGuard} onChange={(e) => setFormulaGuard(e.target.checked)} disabled={busy} />
              <span>{zh ? "保护公式：以 = + - @ 开头的单元格前加单引号" : "Formula guard: prefix cells starting with = + - @"}</span>
            </label>
          )}
        </div>

        {isXlsx && (
          <div className="export-section">
            <div className="export-section-title">{zh ? "Excel 文本保护" : "Excel text protection"}</div>
            <p className="export-note">
              {zh
                ? "自动把以 0 开头的编号、16 位以上长数字、日期或科学计数样式的文本写为文本格式，避免 Excel 改写数据。"
                : "Codes with leading zeros, 16+ digit numbers, and date/scientific-looking text are written as text so Excel can't rewrite them."}
            </p>
            {planLoading && <p className="export-note">{zh ? "正在分析列…" : "Analyzing columns…"}</p>}
            {planError && (
              <p className="license-error" role="alert">
                {planError}
              </p>
            )}
            {plan && !planLoading && (
              <>
                <div className="export-summary">
                  <span>
                    {zh
                      ? `受保护列 ${plan.protectedColumns.length} / ${plan.columns.length}`
                      : `${plan.protectedColumns.length} of ${plan.columns.length} columns protected`}
                  </span>
                  {effectiveScope === "all" && volumes > 1 && (
                    <span className="export-tag">
                      {zh ? `${volumes} 个分卷` : `${volumes} volumes`}
                    </span>
                  )}
                </div>
                {effectiveScope === "all" && volumes > 1 && (
                  <p className="export-hint">
                    {zh
                      ? `超过 ${formatCount(plan.maxDataRows)} 行，将拆分为 name-part1.xlsx、name-part2.xlsx…`
                      : `More than ${formatCount(plan.maxDataRows)} rows — split into name-part1.xlsx, name-part2.xlsx…`}
                  </p>
                )}
                <div className="export-columns">
                  {plan.columns.map((col) => {
                    const value = overrides[col.index] ?? "auto";
                    return (
                      <div className="export-column-row" key={col.index}>
                        <div className="export-column-main">
                          <div className="export-column-name" title={col.name || `#${col.index + 1}`}>
                            <span className="export-column-index">#{col.index + 1}</span>
                            <span className="export-column-label">
                              {col.name || (zh ? "未命名列" : `Column ${col.index + 1}`)}
                            </span>
                          </div>
                          {col.samples.length > 0 && (
                            <div className="export-column-samples" title={col.samples.join(" · ")}>
                              {col.samples.join(" · ")}
                            </div>
                          )}
                          <div className="export-column-tags">
                            {col.protected && (
                              <span className="export-tag">{zh ? "文本保护" : "Text protected"}</span>
                            )}
                            {col.reasons.map((reason) => (
                              <span className="export-tag" key={reason}>
                                {reasonLabel(reason, zh)}
                              </span>
                            ))}
                            {col.precisionRisk && (
                              <span className="export-tag">{zh ? ">15 位数字" : ">15 digits"}</span>
                            )}
                          </div>
                        </div>
                        <TSelect
                          className="export-column-select"
                          value={value}
                          disabled={busy}
                          onChange={(v) => setColumnOverride(col.index, v as ColumnType)}
                          ariaLabel={zh ? `第 ${col.index + 1} 列导出类型` : `Export type for column ${col.index + 1}`}
                          options={[
                            { value: "auto", label: zh ? "自动" : "Auto" },
                            { value: "text", label: zh ? "文本" : "Text" },
                            { value: "number", label: zh ? "数字" : "Number" },
                            { value: "date", label: zh ? "日期" : "Date" },
                          ]}
                        />
                      </div>
                    );
                  })}
                </div>
                {needsPrecisionAck && (
                  <div className="export-warning">
                    <p>
                      {zh ? `以下列含超过 15 位有效数字的值，转为数字会丢失精度：${precisionRiskColumns.map((col) => col.name || `#${col.index + 1}`).join("、")}` : `These columns contain values with more than 15 significant digits; exporting as numbers will lose precision: ${precisionRiskColumns.map((col) => col.name || `#${col.index + 1}`).join(", ")}`}
                    </p>
                    <label className="t-check">
                      <input
                        type="checkbox"
                        checked={precisionAck}
                        onChange={(e) => setPrecisionAck(e.target.checked)}
                        disabled={busy}
                      />
                      <span>
                        {zh ? "我了解可能丢失精度，仍按数字导出" : "I understand precision may be lost and want to export as numbers"}
                      </span>
                    </label>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {scope === "all" && canAll && !allReady && (
          <p className="export-hint">{zh ? "仍在建立完整索引，完成后才能导出全量。" : "Full indexing is still running. Full export becomes available once it finishes."}</p>
        )}
        {error && <p className="license-error" role="alert">{error}</p>}

        <div className="modal-foot">
          <span className="modal-spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {zh ? "取消" : "Cancel"}
          </button>
          <button type="button" className="btn primary" onClick={() => void runExport()} disabled={!exportEnabled}>
            {busy ? (zh ? "导出中…" : "Exporting…") : zh ? "导出…" : "Export…"}
          </button>
        </div>
      </div>
    </div>
  );
}
