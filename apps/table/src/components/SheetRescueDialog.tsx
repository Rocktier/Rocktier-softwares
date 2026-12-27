import { useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import type { Lang } from "../i18n";
import type { RescueResult } from "../types";
import * as api from "../services/api";
import { describeError } from "../lib/errors";
import { defaultRescueName, formatBytes, formatCount } from "../lib/table-utils";

interface SheetRescueDialogProps {
  lang: Lang;
  path: string;
  onClose: () => void;
  onRescued: (result: RescueResult) => void;
}

const REASON_LABELS: Record<string, { zh: string; en: string }> = {
  LEADING_ZERO: { zh: "前导零编号", en: "Leading-zero code" },
  LONG_DIGITS: { zh: "16 位以上长数字", en: "16+ digit number" },
  DATE_OR_SCIENTIFIC: { zh: "日期/科学计数样式", en: "Date/scientific-like" },
  USER_TEXT: { zh: "文本锁定", en: "Locked as text" },
  CELL_IMAGE_RICHDATA: { zh: "#VALUE! 格内嵌图", en: "#VALUE! cell image" },
  CELL_IMAGE_DISPIMG: { zh: "DISPIMG 图片公式", en: "DISPIMG formula image" },
};

function reasonLabel(code: string, zh: boolean): string {
  const entry = REASON_LABELS[code];
  if (!entry) return code;
  return zh ? entry.zh : entry.en;
}

function baseName(path: string): string {
  return path.replace(/^.*[\\/]/, "") || "sheet";
}

export function SheetRescueDialog({ lang, path, onClose, onRescued }: SheetRescueDialogProps) {
  const zh = lang === "zh";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RescueResult | null>(null);
  const name = baseName(path);

  const runRescue = async () => {
    if (busy) return;
    setError(null);
    let dest: string | null = null;
    try {
      const picked = await save({
        defaultPath: defaultRescueName(name),
        filters: [{ name: "Excel Workbook", extensions: ["xlsx"] }],
      });
      dest = typeof picked === "string" ? picked : null;
    } catch (e) {
      setError(describeError(e, lang));
      return;
    }
    if (!dest) return;
    setBusy(true);
    try {
      const res = await api.rescueSheet(path, dest);
      setResult(res);
      onRescued(res);
    } catch (e) {
      setError(describeError(e, lang));
    } finally {
      setBusy(false);
    }
  };

  const changes = result ? result.changes.slice(0, 50) : [];

  return (
    <div className="modal-overlay" onClick={() => !busy && onClose()}>
      <div
        className="modal rescue-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={zh ? "Sheet Rescue 本地无损修复" : "Sheet Rescue local repair"}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>{zh ? "Sheet Rescue · 本地无损修复" : "Sheet Rescue · local lossless repair"}</h2>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label={zh ? "关闭" : "Close"}>
            ×
          </button>
        </div>

        <div className="export-section">
          <div className="export-section-title">{zh ? "文件" : "File"}</div>
          <p className="rescue-file" title={path}>{name}</p>
          <p className="export-note">
            {zh
              ? "桌面端直通 Sheet Rescue 内核：把 #VALUE! 格内嵌图抬成浮动图片、把长编号/前导零锁回文本，老 .xls 整份转成 .xlsx。全程本地处理，不受浏览器 100MB 限制，源文件只读不改写。"
              : "Desktop runs the Sheet Rescue engine locally: lifts #VALUE! cell images to floating images, locks long IDs and leading zeros back to text, and converts legacy .xls to .xlsx. No browser 100MB cap; the source file is never modified."}
          </p>
          <div className="modal-actions">
            <button type="button" className="btn primary" onClick={() => void runRescue()} disabled={busy}>
              {busy
                ? zh ? "正在无损修复…" : "Repairing…"
                : result
                  ? zh ? "再次修复并导出…" : "Repair & export again…"
                  : zh ? "一键修复并导出…" : "Repair & export…"}
            </button>
          </div>
        </div>

        {error && (
          <p className="license-error" role="alert">
            {error}
          </p>
        )}

        {result && (
          <div className="export-section">
            <div className="export-section-title">{zh ? "修复回执" : "Repair receipt"}</div>
            <div className="export-summary">
              <span>
                {zh
                  ? `已写出 ${formatBytes(result.bytes)} → ${baseName(result.path)}`
                  : `Wrote ${formatBytes(result.bytes)} → ${baseName(result.path)}`}
              </span>
              {result.converted && <span className="export-tag">{zh ? ".xls 已转 .xlsx" : ".xls converted"}</span>}
            </div>
            <dl className="t-profiler-list">
              <div className="t-profiler-row">
                <dt>{zh ? "工作表" : "Sheets"}</dt>
                <dd className="t-profiler-value">{formatCount(result.sheets)}</dd>
              </div>
              <div className="t-profiler-row">
                <dt>{zh ? "锁回文本的单元格" : "Cells locked as text"}</dt>
                <dd className="t-profiler-value">{formatCount(result.locked)}</dd>
              </div>
              <div className="t-profiler-row">
                <dt>{zh ? "抬成浮动图片" : "Images lifted"}</dt>
                <dd className="t-profiler-value">{formatCount(result.images)}</dd>
              </div>
            </dl>
            {result.reasons.length > 0 && (
              <div className="rescue-reasons">
                {result.reasons.map((entry) => (
                  <span className="export-tag" key={entry.reason}>
                    {reasonLabel(entry.reason, zh)} × {formatCount(entry.count)}
                  </span>
                ))}
              </div>
            )}
            {result.locked === 0 && result.images === 0 && !result.converted && (
              <p className="export-note">
                {zh ? "未发现需要修复的风险单元格，仍已按原样写出 .xlsx。" : "No risky cells found; the workbook was still written as-is."}
              </p>
            )}
            {changes.length > 0 && (
              <div className="rescue-changes">
                {changes.map((change, idx) => (
                  <div className="rescue-change-row" key={`${change.sheet}:${change.cell}:${idx}`}>
                    <span className="rescue-change-cell">{change.sheet}!{change.cell}</span>
                    <span className="rescue-change-value" title={change.value}>{change.value}</span>
                    <span className="rescue-change-reason">{reasonLabel(change.reason, zh)}</span>
                  </div>
                ))}
              </div>
            )}
            {result.truncated && (
              <p className="export-note">
                {zh
                  ? `修复明细超过 ${formatCount(result.changes.length)} 条，仅展示前 50 条。`
                  : `More than ${formatCount(result.changes.length)} changes; showing the first 50.`}
              </p>
            )}
          </div>
        )}

        <div className="modal-foot">
          <span className="modal-spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {zh ? "关闭" : "Close"}
          </button>
        </div>
      </div>
    </div>
  );
}
