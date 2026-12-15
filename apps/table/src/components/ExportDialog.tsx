import { useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import type { Lang } from "../i18n";
import type { ExportResult, SessionInfo } from "../types";
import * as api from "../services/api";
import { describeError } from "../lib/errors";
import { canExportScope, defaultExportName, formatCount } from "../lib/table-utils";

interface ExportDialogProps {
  lang: Lang;
  session: SessionInfo;
  onClose: () => void;
  onExported: (result: ExportResult) => void;
  onNeedLicense: () => void;
}

export function ExportDialog({ lang, session, onClose, onExported, onNeedLicense }: ExportDialogProps) {
  const zh = lang === "zh";
  const [scope, setScope] = useState<"preview" | "all">("preview");
  const [outDelim, setOutDelim] = useState<"," | "\t">(session.delimiter === "\t" ? "\t" : ",");
  const [header, setHeader] = useState(true);
  const [formulaGuard, setFormulaGuard] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const canAll = canExportScope("all", session.fullAccess) && !session.capped;
  const allReady = session.complete;
  const ext = outDelim === "\t" ? "tsv" : "csv";

  const runExport = async () => {
    if (busy) return;
    if (scope === "all" && !allReady) return;
    setError(null);
    let dest: string | null = null;
    try {
      const picked = await save({
        defaultPath: defaultExportName(session.name, scope, outDelim),
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
      });
      dest = typeof picked === "string" ? picked : null;
    } catch (e) {
      setError(describeError(e, lang));
      return;
    }
    if (!dest) return;
    setBusy(true);
    try {
      const res = await api.exportTable(dest, { scope, delimiter: outDelim, header, formulaGuard });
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
                  ? `前 ${formatCount(Math.min(session.previewLimit, 10000))} 行，按原样导出，不做清洗`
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
              <input type="radio" name="export-delim" checked={outDelim === ","} onChange={() => setOutDelim(",")} disabled={busy} />
              <span>CSV</span>
            </label>
            <label className="t-radio t-radio-inline">
              <input type="radio" name="export-delim" checked={outDelim === "\t"} onChange={() => setOutDelim("\t")} disabled={busy} />
              <span>TSV</span>
            </label>
          </div>
        </div>

        <div className="export-section">
          <div className="export-section-title">{zh ? "选项" : "Options"}</div>
          <label className="t-check">
            <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} disabled={busy} />
            <span>{zh ? "包含表头" : "Include header row"}</span>
          </label>
          <label className="t-check">
            <input type="checkbox" checked={formulaGuard} onChange={(e) => setFormulaGuard(e.target.checked)} disabled={busy} />
            <span>{zh ? "保护公式：以 = + - @ 开头的单元格前加单引号" : "Formula guard: prefix cells starting with = + - @"}</span>
          </label>
        </div>

        {scope === "all" && canAll && !allReady && (
          <p className="export-hint">{zh ? "仍在建立完整索引，完成后才能导出全量。" : "Full indexing is still running. Full export becomes available once it finishes."}</p>
        )}
        {error && <p className="license-error" role="alert">{error}</p>}

        <div className="modal-foot">
          <span className="modal-spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {zh ? "取消" : "Cancel"}
          </button>
          <button type="button" className="btn primary" onClick={() => void runExport()} disabled={busy || (scope === "all" && (!canAll || !allReady))}>
            {busy ? (zh ? "导出中…" : "Exporting…") : zh ? "导出…" : "Export…"}
          </button>
        </div>
      </div>
    </div>
  );
}
