import { useEffect, useRef, useState } from "react";
import type { Lang } from "../i18n";
import type { ColumnProfile, SessionInfo } from "../types";
import * as api from "../services/api";
import { describeError } from "../lib/errors";
import { formatCount, formatProfileNumber } from "../lib/table-utils";

interface ColumnProfilerProps {
  lang: Lang;
  session: SessionInfo;
  column: number;
  onClose: () => void;
}

export function ColumnProfiler({ lang, session, column, onClose }: ColumnProfilerProps) {
  const zh = lang === "zh";
  const [result, setResult] = useState<ColumnProfile | null>(null);
  const [busy, setBusy] = useState(true);
  const [scanned, setScanned] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const runRef = useRef(0);
  const activeRef = useRef(false);

  useEffect(() => {
    runRef.current += 1;
    const runId = runRef.current;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    setResult(null);
    setError(null);
    setBusy(true);
    setScanned(0);

    const start = async () => {
      try {
        // 先串行化一次取消，避免上一次卸载/重扫的取消请求晚到并打断本次扫描。
        await api.cancelProfile().catch(() => {});
        if (disposed || runId !== runRef.current) return;
        const un = await api.onProfileProgress((payload) => {
          if (disposed || payload.job !== session.job || payload.column !== column) return;
          setScanned(payload.scannedRows);
        });
        if (disposed) {
          un();
          return;
        }
        unlisten = un;
        activeRef.current = true;
        const res = await api.profileColumn(column);
        activeRef.current = false;
        if (disposed || runId !== runRef.current) return;
        setScanned(res.totalRows);
        setResult(res);
        setBusy(false);
      } catch (e) {
        activeRef.current = false;
        if (disposed || runId !== runRef.current) return;
        setError(describeError(e, lang));
        setBusy(false);
      }
    };
    void start();

    return () => {
      disposed = true;
      unlisten?.();
      if (activeRef.current) {
        activeRef.current = false;
        api.cancelProfile().catch(() => {});
      }
    };
  }, [session.job, column, nonce, lang]);

  const label = session.header[column] || (zh ? `列 ${column + 1}` : `Column ${column + 1}`);
  const uniqueText = result
    ? formatCount(result.unique) + (result.uniqueCapped ? "+" : "")
    : "0";

  const rows: Array<{ label: string; value: string }> = result
    ? [
        { label: zh ? "总行数" : "Total rows", value: formatCount(result.totalRows) },
        { label: zh ? "非空" : "Non-empty", value: formatCount(result.nonEmpty) },
        { label: zh ? "空值" : "Empty", value: formatCount(result.empty) },
        { label: zh ? "唯一值" : "Unique", value: uniqueText },
      ]
    : [];

  const numericRows: Array<{ label: string; value: string }> =
    result && result.numeric
      ? [
          { label: "Min", value: formatProfileNumber(result.min ?? Number.NaN) },
          { label: "Max", value: formatProfileNumber(result.max ?? Number.NaN) },
          { label: zh ? "合计" : "Sum", value: formatProfileNumber(result.sum) },
          { label: zh ? "平均" : "Avg", value: formatProfileNumber(result.avg) },
        ]
      : [];

  return (
    <aside className="t-profiler" aria-label={zh ? "列统计" : "Column profiler"}>
      <div className="t-profiler-head">
        <div className="t-profiler-title">
          <span className="t-profiler-kicker">{zh ? "列统计" : "Column profiler"}</span>
          <strong title={label}>{label}</strong>
        </div>
        <button
          type="button"
          className="t-icon-btn"
          onClick={onClose}
          aria-label={zh ? "关闭列统计" : "Close column profiler"}
        >
          ×
        </button>
      </div>

      {busy && (
        <div className="t-profiler-status">
          <span>{zh ? "正在后台扫描该列…" : "Scanning this column in the background…"}</span>
          <span className="t-profiler-progress t-status-num">
            {formatCount(scanned)}
          </span>
          <button
            type="button"
            className="t-btn"
            onClick={() => {
              api.cancelProfile().catch(() => {});
            }}
          >
            {zh ? "取消" : "Cancel"}
          </button>
        </div>
      )}

      {!busy && error && (
        <p className="license-error" role="alert">
          {error}
        </p>
      )}

      {!busy && result?.cancelled && (
        <div className="t-profiler-status">
          <span>{zh ? "扫描已取消。" : "Scan cancelled."}</span>
          <button type="button" className="t-btn" onClick={() => setNonce((v) => v + 1)}>
            {zh ? "重新扫描" : "Scan again"}
          </button>
        </div>
      )}

      {!busy && result && !result.cancelled && (
        <>
          <dl className="t-profiler-list">
            {rows.map((row) => (
              <div className="t-profiler-row" key={row.label}>
                <dt>{row.label}</dt>
                <dd className="t-profiler-value">{row.value}</dd>
              </div>
            ))}
          </dl>
          {result.numeric && (
            <dl className="t-profiler-list">
              {numericRows.map((row) => (
                <div className="t-profiler-row" key={row.label}>
                  <dt>{row.label}</dt>
                  <dd className="t-profiler-value">{row.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {result.uniqueCapped && (
            <p className="export-note">
              {zh ? "唯一值超过 20 万，已停止精确去重计数。" : "Unique count stopped at 200,000 values."}
            </p>
          )}
          {!result.complete && !session.fullAccess && (
            <p className="export-note">
              {zh ? "免费预览只统计前 10,000 行。" : "Free preview profiles the first 10,000 rows only."}
            </p>
          )}
          {session.fullAccess && !result.complete && (
            <p className="export-note">
              {zh ? "扫描在读完前停止。" : "The scan stopped before the end of the file."}
            </p>
          )}
          <button type="button" className="t-btn" onClick={() => setNonce((v) => v + 1)}>
            {zh ? "重新扫描" : "Scan again"}
          </button>
        </>
      )}
    </aside>
  );
}
