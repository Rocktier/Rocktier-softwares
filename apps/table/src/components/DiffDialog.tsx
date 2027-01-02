import { useEffect, useRef, useState } from "react";
import { open as pickPath, save } from "@tauri-apps/plugin-dialog";
import type { Lang } from "../i18n";
import type { DiffCell, DiffKeySuggestion, DiffRow, DiffSummary, SessionInfo, ViewTransform } from "../types";
import * as api from "../services/api";
import { describeError } from "../lib/errors";
import { diffCapsules, formatBytes, formatCount, formatSigned } from "../lib/table-utils";
import { TSelect } from "./TSelect";

interface DiffDialogProps {
  lang: Lang;
  session: SessionInfo | null;
  view: ViewTransform | null;
  onClose: () => void;
  onDone?: (message: string) => void;
  onNeedLicense?: () => void;
}

type KindFilter = "all" | "added" | "removed" | "modified";

/** 一次向后端取 500 条明细；前端最多留 5,000 条，再多就该导出审计件慢慢看。 */
const PAGE_ROWS = 500;
const CLIENT_ROW_CAP = 5_000;

function baseName(path: string): string {
  return path.replace(/^.*[\\/]/, "") || path;
}

function rawError(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : String(e ?? "");
}

export function DiffDialog({ lang, session, view, onClose, onDone, onNeedLicense }: DiffDialogProps) {
  const zh = lang === "zh";
  const [right, setRight] = useState("");
  const [keys, setKeys] = useState<string[]>([]);
  const [mode, setMode] = useState<"keyed" | "row_order">("keyed");
  const [ignoreCase, setIgnoreCase] = useState(false);
  const [suggestions, setSuggestions] = useState<DiffKeySuggestion[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<DiffSummary | null>(null);
  const [rows, setRows] = useState<DiffRow[]>([]);
  const [kind, setKind] = useState<KindFilter>("all");
  const [exporting, setExporting] = useState(false);
  const generation = useRef(0);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    api
      .onDragDropMany((paths) => {
        if (disposed || paths.length === 0) return;
        void chooseRight(paths[0]);
      })
      .then((un) => {
        if (disposed) un();
        else unlisten = un;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const chooseRight = async (path: string) => {
    setRight(path);
    setSummary(null);
    setRows([]);
    setError(null);
    try {
      const found = await api.suggestDiffKeys(path);
      setSuggestions(found);
      // 只在用户还没自己选列时预填，且只接受近乎唯一的列，避免拿一列备注当主键。
      setKeys((prev) => {
        if (prev.length > 0) return prev;
        const best = found.find((s) => s.uniqueness >= 0.98 && s.emptyValues === 0);
        return best ? [best.column] : [];
      });
      if (found.length === 0) setMode("row_order");
    } catch (e) {
      setSuggestions([]);
      setError(describeError(rawError(e), lang));
    }
  };

  const pickRight = async () => {
    try {
      const picked = await pickPath({
        multiple: false,
        title: zh ? "选择要比对的第二个表格" : "Choose the second table to compare",
        filters: [{ name: "Tables", extensions: ["csv", "tsv", "tab", "txt", "xlsx", "xls"] }],
      });
      if (typeof picked === "string" && picked) await chooseRight(picked);
    } catch (e) {
      setError(describeError(rawError(e), lang));
    }
  };

  const toggleKey = (name: string) => {
    setKeys((prev) => {
      if (prev.includes(name)) return prev.filter((k) => k !== name);
      if (prev.length >= 2) return prev;
      return [...prev, name];
    });
  };

  const loadPage = async (start: number, carry: DiffRow[]) => {
    const gen = generation.current;
    const page = await api.getDiffRows(start, PAGE_ROWS);
    if (gen !== generation.current) return;
    setRows([...carry, ...page]);
  };

  const run = async () => {
    if (!right) return;
    setBusy(true);
    setError(null);
    generation.current += 1;
    try {
      const res = await api.diffTables(right, { mode, keyColumns: keys, ignoreCase }, view);
      setSummary(res);
      setKind("all");
      setRows([]);
      if (res.detailRows > 0) await loadPage(0, []);
    } catch (e) {
      const raw = rawError(e);
      if (raw.includes("LICENSE_EXPIRED")) onNeedLicense?.();
      setError(describeError(raw, lang));
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    void api.cancelDiff().catch(() => {});
  };

  const exportAudit = async () => {
    if (!summary) return;
    setExporting(true);
    setError(null);
    try {
      const stem = `${baseName(summary.leftName).replace(/\.[^.]+$/, "")}-vs-${baseName(
        summary.rightName,
      ).replace(/\.[^.]+$/, "")}`;
      const dest = await save({
        title: zh ? "导出差异审计表" : "Export diff audit",
        defaultPath: `${stem}-diff.xlsx`,
        filters: [{ name: "Excel", extensions: ["xlsx"] }],
      });
      if (!dest) return;
      const res = await api.exportDiffAudit(dest);
      onDone?.(
        zh
          ? `已导出差异审计表（${formatCount(res.detailRows)} 条差异 · ${formatBytes(res.bytes)}）`
          : `Diff audit exported (${formatCount(res.detailRows)} changes · ${formatBytes(res.bytes)})`,
      );
    } catch (e) {
      const raw = rawError(e);
      if (raw.includes("LICENSE_EXPIRED")) onNeedLicense?.();
      setError(describeError(raw, lang));
    } finally {
      setExporting(false);
    }
  };

  const candidateColumns = session?.header ?? [];
  const shown = kind === "all" ? rows : rows.filter((r) => r.kind === kind);
  const canLoadMore = !!summary && rows.length < summary.detailRows && rows.length < CLIENT_ROW_CAP;
  const clean = !!summary && summary.added + summary.removed + summary.modified === 0;

  return (
    <div className="modal-overlay" onClick={() => !busy && onClose()}>
      <div
        className="modal diff-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={zh ? "双表差异比对" : "Compare tables"}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>{zh ? "双表差异比对" : "Compare two tables"}</h2>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label={zh ? "关闭" : "Close"}>
            ×
          </button>
        </div>

        <div className="export-section">
          <div className="export-section-title">{zh ? "跟谁比" : "Compare against"}</div>
          <p className="export-note">
            {zh
              ? `当前表：${session ? baseName(session.name) : "—"}（${formatCount(session?.totalRows ?? 0)} 行）`
              : `Current table: ${session ? baseName(session.name) : "—"} (${formatCount(session?.totalRows ?? 0)} rows)`}
          </p>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={() => void pickRight()} disabled={busy}>
              {zh ? "选择表格…" : "Choose table…"}
            </button>
            <span className="export-note" title={right}>
              {right ? baseName(right) : zh ? "也可以直接把文件拖进来" : "or drop a file anywhere"}
            </span>
          </div>
        </div>

        {right && (
          <div className="export-section">
            <div className="export-section-title">{zh ? "怎么算同一行" : "How rows match"}</div>
            <div className="modal-actions">
              <button
                type="button"
                className={`t-btn${mode === "keyed" ? " t-btn-active" : ""}`}
                onClick={() => setMode("keyed")}
                disabled={busy}
                aria-pressed={mode === "keyed"}
              >
                {zh ? "按主键（无视行序）" : "By key (any row order)"}
              </button>
              <button
                type="button"
                className={`t-btn${mode === "row_order" ? " t-btn-active" : ""}`}
                onClick={() => setMode("row_order")}
                disabled={busy}
                aria-pressed={mode === "row_order"}
              >
                {zh ? "按行序逐行比" : "Row by row"}
              </button>
            </div>
            {mode === "keyed" && (
              <>
                {suggestions.length > 0 && (
                  <div className="diff-suggest">
                    <span className="export-note">{zh ? "推荐主键：" : "Suggested keys:"}</span>
                    {suggestions.slice(0, 3).map((s) => (
                      <button
                        type="button"
                        key={s.column}
                        className="t-btn t-btn-sm"
                        onClick={() => setKeys([s.column])}
                        disabled={busy}
                        title={zh
                          ? `采样 ${formatCount(s.sampledRows)} 行，${(s.uniqueness * 100).toFixed(1)}% 唯一，空值 ${formatCount(s.emptyValues)}`
                          : `${formatCount(s.sampledRows)} rows sampled, ${(s.uniqueness * 100).toFixed(1)}% unique, ${formatCount(s.emptyValues)} empty`}
                      >
                        {s.column} · {(s.uniqueness * 100).toFixed(0)}%
                      </button>
                    ))}
                  </div>
                )}
                <div className="diff-keylist" role="group" aria-label={zh ? "主键列" : "Key columns"}>
                  {candidateColumns.slice(0, 60).map((name) => (
                    <label className="t-check" key={name}>
                      <input
                        type="checkbox"
                        checked={keys.includes(name)}
                        disabled={busy || (keys.length >= 2 && !keys.includes(name))}
                        onChange={() => toggleKey(name)}
                      />
                      <span>{name}</span>
                    </label>
                  ))}
                </div>
                {candidateColumns.length > 60 && (
                  <p className="export-note">{zh ? "只列出前 60 列。" : "Only the first 60 columns are listed."}</p>
                )}
              </>
            )}
            <label className="t-check">
              <input
                type="checkbox"
                checked={ignoreCase}
                disabled={busy}
                onChange={(e) => setIgnoreCase(e.target.checked)}
              />
              <span>{zh ? "忽略大小写" : "Ignore letter case"}</span>
            </label>
          </div>
        )}

        <div className="modal-actions">
          <button
            type="button"
            className="t-btn t-primary"
            onClick={() => void run()}
            disabled={busy || !right || (mode === "keyed" && keys.length === 0)}
          >
            {busy ? (zh ? "比对中…" : "Comparing…") : zh ? "开始比对" : "Compare"}
          </button>
          {busy && (
            <button type="button" className="btn" onClick={cancel}>
              {zh ? "取消" : "Cancel"}
            </button>
          )}
          {summary && !busy && (
            <button type="button" className="btn" onClick={() => void exportAudit()} disabled={exporting}>
              {exporting ? (zh ? "导出中…" : "Exporting…") : zh ? "导出差异审计表 (.xlsx)" : "Export audit (.xlsx)"}
            </button>
          )}
          {summary && !busy && (
            <TSelect
              value={kind}
              ariaLabel={zh ? "差异筛选" : "Filter changes"}
              onChange={(v) => setKind(v as KindFilter)}
              options={[
                { value: "all", label: zh ? "全部差异" : "All changes" },
                { value: "modified", label: zh ? "仅改动" : "Modified only" },
                { value: "added", label: zh ? "仅新增" : "Added only" },
                { value: "removed", label: zh ? "仅删除" : "Removed only" },
              ]}
            />
          )}
        </div>

        {error && <p className="export-warning">{error}</p>}

        {summary && (
          <div className="diff-result">
            <div className={`diff-capsules${clean ? " diff-clean" : ""}`}>{diffCapsules(summary, zh)}</div>
            <p className="export-note">
              {zh
                ? `${baseName(summary.leftName)} ${formatCount(summary.leftRows)} 行 ↔ ${baseName(summary.rightName)} ${formatCount(summary.rightRows)} 行 · 比对 ${formatCount(summary.columns.length)} 列`
                : `${baseName(summary.leftName)} ${formatCount(summary.leftRows)} rows ↔ ${baseName(summary.rightName)} ${formatCount(summary.rightRows)} rows · ${formatCount(summary.columns.length)} columns compared`}
            </p>
            {summary.previewLimited && (
              <p className="export-warning">
                {zh ? "未购买版本只比对前 10,000 行；购买后比对全量数据。" : "Without a license only the first 10,000 rows are compared. A license compares everything."}
              </p>
            )}
            {summary.cancelled && (
              <p className="export-warning">
                {zh ? "比对已取消，结果只覆盖取消前扫描到的行。" : "Comparison cancelled; the result only covers rows scanned before cancellation."}
              </p>
            )}
            {summary.detailsTruncated && (
              <p className="export-warning">
                {zh
                  ? `差异过多，明细只保留前 ${formatCount(500_000)} 条；计数仍是全量准确的。`
                  : `Too many changes — details are capped at ${formatCount(500_000)}. The counts stay exact.`}
              </p>
            )}
            {(summary.duplicateKeysLeft > 0 || summary.duplicateKeysRight > 0) && (
              <p className="export-warning">
                {zh
                  ? `主键有重复：左表 ${formatCount(summary.duplicateKeysLeft)} 行、右表 ${formatCount(summary.duplicateKeysRight)} 行同键只比第一次出现的那行。换主键更稳。`
                  : `Duplicate keys: left ${formatCount(summary.duplicateKeysLeft)} rows, right ${formatCount(summary.duplicateKeysRight)} rows. Only the first row of each key is compared — try another key.`}
              </p>
            )}
            {(summary.columnsOnlyLeft.length > 0 || summary.columnsOnlyRight.length > 0) && (
              <p className="export-note">
                {zh
                  ? `未参与比对：仅左表有 ${summary.columnsOnlyLeft.join("、") || "—"}；仅右表有 ${summary.columnsOnlyRight.join("、") || "—"}。`
                  : `Not compared — left only: ${summary.columnsOnlyLeft.join(", ") || "—"}; right only: ${summary.columnsOnlyRight.join(", ") || "—"}。`}
              </p>
            )}
            {summary.numericTotals.length > 0 && (
              <div className="diff-totals" aria-label={zh ? "数值列合计变动" : "Numeric column totals"}>
                {summary.numericTotals.slice(0, 6).map((t) => (
                  <span className="diff-total" key={t.column} title={zh ? `${formatSigned(t.oldSum)} → ${formatSigned(t.newSum)}` : `${formatSigned(t.oldSum)} → ${formatSigned(t.newSum)}`}>
                    {t.name} {formatSigned(t.delta)}
                  </span>
                ))}
              </div>
            )}

            {shown.length === 0 ? (
              <p className="export-note">
                {summary.detailRows === 0
                  ? (zh ? "两份表在这些列上完全一致。" : "The two tables are identical across the compared columns.")
                  : (zh ? "当前筛选下没有已加载的差异行。" : "No loaded rows match this filter.")}
              </p>
            ) : (
              <table className="diff-table">
                <thead>
                  <tr>
                    <th className="diff-col-kind">{zh ? "状态" : "Status"}</th>
                    <th className="diff-col-key">{summary.keyColumns.join(" + ") || (zh ? "行号" : "Row")}</th>
                    <th className="diff-col-num">#L</th>
                    <th className="diff-col-num">#R</th>
                    {summary.columns.map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row, i) => (
                    <DiffRowView key={`${row.kind}-${row.key}-${i}`} row={row} />
                  ))}
                </tbody>
              </table>
            )}

            {canLoadMore && shown.length > 0 && (
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void loadPage(rows.length, rows).catch((e) => setError(describeError(rawError(e), lang)))}
                >
                  {zh
                    ? `再加载 ${formatCount(PAGE_ROWS)} 条（已加载 ${formatCount(rows.length)} / ${formatCount(summary.detailRows)}）`
                    : `Load ${formatCount(PAGE_ROWS)} more (${formatCount(rows.length)} of ${formatCount(summary.detailRows)})`}
                </button>
              </div>
            )}
            {!busy && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  generation.current += 1;
                  setSummary(null);
                  setRows([]);
                }}
              >
                {zh ? "返回重设" : "Back to setup"}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function DiffRowView({ row }: { row: DiffRow }) {
  const cells = new Map<number, DiffCell>();
  for (const c of row.cells) cells.set(c.column, c);
  const badge = row.kind === "added" ? "+" : row.kind === "removed" ? "−" : "~";
  return (
    <tr className={`diff-row diff-row-${row.kind}`}>
      <td className="diff-col-kind">
        <span className="diff-badge" title={row.kind}>
          {badge}
        </span>
      </td>
      <td className="diff-col-key" title={row.key}>
        {row.key}
      </td>
      <td className="diff-col-num">{row.leftRow === null ? "—" : row.leftRow + 1}</td>
      <td className="diff-col-num">{row.rightRow === null ? "—" : row.rightRow + 1}</td>
      {row.values.map((value, col) => {
        const cell = cells.get(col);
        if (!cell) {
          return (
            <td key={col} title={value}>
              {value}
            </td>
          );
        }
        const change =
          cell.delta === null
            ? ""
            : ` · Δ ${formatSigned(cell.delta)}${cell.pctChange === null ? "" : ` (${formatSigned(cell.pctChange, 1)}%)`}`;
        return (
          <td className="diff-cell-changed" key={col} title={`${cell.old} → ${cell.new}${change}`}>
            <span className="diff-old">{cell.old}</span>
            <span className="diff-arrow" aria-hidden="true">
              →
            </span>
            <span className="diff-new">{cell.new}</span>
            {cell.delta !== null && (
              <span className="diff-delta">
                {formatSigned(cell.delta)}
                {cell.pctChange !== null && ` (${formatSigned(cell.pctChange, 1)}%)`}
              </span>
            )}
          </td>
        );
      })}
    </tr>
  );
}
