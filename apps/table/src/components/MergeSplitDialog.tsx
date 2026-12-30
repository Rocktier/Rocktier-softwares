import { useEffect, useState } from "react";
import { open as pickPath, save } from "@tauri-apps/plugin-dialog";
import type { Lang } from "../i18n";
import type { MergeResult, SessionInfo, SplitResult } from "../types";
import * as api from "../services/api";
import { describeError } from "../lib/errors";
import { delimiterLabel, formatBytes, formatCount } from "../lib/table-utils";
import { TSelect } from "./TSelect";

interface MergeSplitDialogProps {
  lang: Lang;
  session: SessionInfo | null;
  onClose: () => void;
  onDone?: (message: string) => void;
}

type Mode = "merge" | "split";

function baseName(path: string): string {
  return path.replace(/^.*[\\/]/, "") || path;
}

function folderOf(path: string): string {
  const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return idx > 0 ? path.slice(0, idx) : path;
}

export function MergeSplitDialog({ lang, session, onClose, onDone }: MergeSplitDialogProps) {
  const zh = lang === "zh";
  const [mode, setMode] = useState<Mode>("merge");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const [mergePaths, setMergePaths] = useState<string[]>([]);
  const [align, setAlign] = useState<"union_by_header" | "by_position">("union_by_header");
  const [includeSource, setIncludeSource] = useState(false);
  const [mergeDest, setMergeDest] = useState("");
  const [mergeResult, setMergeResult] = useState<MergeResult | null>(null);

  const [splitColumn, setSplitColumn] = useState(0);
  const [splitFormat, setSplitFormat] = useState<"csv" | "xlsx">("csv");
  const [outDir, setOutDir] = useState("");
  const [splitConfirm, setSplitConfirm] = useState(false);
  const [splitResult, setSplitResult] = useState<SplitResult | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    api
      .onDragDropMany((paths) => {
        if (disposed) return;
        setMergePaths((prev) => {
          const next = [...prev];
          for (const p of paths) if (!next.includes(p)) next.push(p);
          return next;
        });
        setMode("merge");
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

  useEffect(() => {
    if (!splitConfirm) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [splitConfirm, busy, onClose]);

  const columnOptions = session
    ? Array.from({ length: Math.max(1, session.columns) }, (_, c) => ({
        value: c,
        label: session.header[c] || (zh ? `列 ${c + 1}` : `Column ${c + 1}`),
      }))
    : [];

  const pickMergeFiles = async () => {
    try {
      const picked = await pickPath({
        multiple: true,
        title: zh ? "选择要合并的表格文件" : "Choose tables to merge",
        filters: [
          { name: "Tables", extensions: ["csv", "tsv", "tab", "txt", "xlsx", "xls"] },
        ],
      });
      if (!picked) return;
      const list = Array.isArray(picked) ? picked : [picked];
      setMergePaths((prev) => {
        const next = [...prev];
        for (const p of list) if (!next.includes(p)) next.push(p);
        return next;
      });
    } catch (e) {
      setError(describeError(e, lang));
    }
  };

  const pickMergeFolder = async () => {
    try {
      const picked = await pickPath({
        directory: true,
        multiple: false,
        title: zh ? "选择要合并的文件夹" : "Choose a folder to merge",
      });
      if (typeof picked === "string" && picked) {
        setMergePaths((prev) => (prev.includes(picked) ? prev : [...prev, picked]));
      }
    } catch (e) {
      setError(describeError(e, lang));
    }
  };

  const pickMergeDest = async () => {
    try {
      const picked = await save({
        defaultPath: zh ? "merged.xlsx" : "merged.xlsx",
        filters: [
          { name: "Excel Workbook", extensions: ["xlsx"] },
          { name: "CSV", extensions: ["csv"] },
          { name: "TSV", extensions: ["tsv"] },
        ],
      });
      if (typeof picked === "string" && picked) setMergeDest(picked);
    } catch (e) {
      setError(describeError(e, lang));
    }
  };

  const pickOutDir = async () => {
    try {
      const picked = await pickPath({
        directory: true,
        multiple: false,
        title: zh ? "选择拆表输出文件夹" : "Choose output folder for split tables",
      });
      if (typeof picked === "string" && picked) setOutDir(picked);
    } catch (e) {
      setError(describeError(e, lang));
    }
  };

  const runMerge = async () => {
    if (busy) return;
    setError(null);
    setInfo(null);
    setMergeResult(null);
    if (mergePaths.length === 0) {
      setError(zh ? "请先添加至少一个文件或文件夹。" : "Add at least one file or folder first.");
      return;
    }
    if (!mergeDest) {
      setError(zh ? "请选择合并输出文件。" : "Choose an output file for the merge.");
      return;
    }
    setBusy(true);
    try {
      const res = await api.mergeTables(mergePaths, mergeDest, {
        align,
        includeSource,
      });
      setMergeResult(res);
      if (res.cancelled) {
        setInfo(zh ? "合并已取消。" : "Merge cancelled.");
      } else {
        const msg = zh
          ? `已合并 ${res.sources} 个来源 · ${formatCount(res.rows)} 行 · ${formatBytes(res.bytes)}`
          : `Merged ${res.sources} sources · ${formatCount(res.rows)} rows · ${formatBytes(res.bytes)}`;
        setInfo(msg);
        onDone?.(msg);
      }
    } catch (e) {
      const raw = typeof e === "string" ? e : e instanceof Error ? e.message : String(e ?? "");
      setError(describeError(raw, lang));
    } finally {
      setBusy(false);
    }
  };

  const runSplit = async (confirmed: boolean) => {
    if (busy || !session) return;
    setError(null);
    setInfo(null);
    setSplitResult(null);
    if (!outDir) {
      setError(zh ? "请选择输出文件夹。" : "Choose an output folder.");
      return;
    }
    setBusy(true);
    try {
      const res = await api.splitTableByColumn(splitColumn, outDir, {
        format: splitFormat,
        confirmed,
      });
      setSplitConfirm(false);
      setSplitResult(res);
      if (res.cancelled) {
        setInfo(zh ? "拆表已取消。" : "Split cancelled.");
      } else {
        const msg = zh
          ? `已生成 ${res.fileCount} 个文件 · ${formatCount(res.rows)} 行${res.skippedEmpty > 0 ? ` · 跳过空值 ${formatCount(res.skippedEmpty)} 行` : ""}`
          : `Created ${res.fileCount} files · ${formatCount(res.rows)} rows${res.skippedEmpty > 0 ? ` · skipped ${formatCount(res.skippedEmpty)} empty` : ""}`;
        setInfo(msg);
        onDone?.(msg);
      }
    } catch (e) {
      const raw = typeof e === "string" ? e : e instanceof Error ? e.message : String(e ?? "");
      if (raw.includes("SPLIT_TOO_MANY_GROUPS")) {
        setSplitConfirm(true);
        setError(describeError(raw, lang));
      } else {
        setSplitConfirm(false);
        setError(describeError(raw, lang));
      }
    } finally {
      setBusy(false);
    }
  };

  const openFolder = (path: string) => {
    void api.openOutputFolder(path).catch((e) => setError(describeError(e, lang)));
  };

  const mergeFolder = mergeResult ? folderOf(mergeResult.path) : "";

  return (
    <div className="modal-overlay" onClick={() => !busy && onClose()}>
      <div
        className="modal merge-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={zh ? "合并 / 拆表" : "Merge / Split"}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>{zh ? "多表合并 / 按列拆表" : "Merge tables / Split by column"}</h2>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label={zh ? "关闭" : "Close"}>
            ×
          </button>
        </div>

        <div className="modal-actions">
          <button
            type="button"
            className={`t-btn${mode === "merge" ? " t-btn-active" : ""}`}
            onClick={() => setMode("merge")}
            disabled={busy}
            aria-pressed={mode === "merge"}
          >
            {zh ? "合并" : "Merge"}
          </button>
          <button
            type="button"
            className={`t-btn${mode === "split" ? " t-btn-active" : ""}`}
            onClick={() => setMode("split")}
            disabled={busy}
            aria-pressed={mode === "split"}
          >
            {zh ? "按列拆表" : "Split by column"}
          </button>
        </div>

        {mode === "merge" ? (
          <>
            <div className="export-section">
              <div className="export-section-title">{zh ? "来源文件（可直接拖入文件或文件夹）" : "Source files (drop files or folders)"}</div>
              <div className="merge-list">
                {mergePaths.length === 0 ? (
                  <p className="export-note">{zh ? "尚未选择文件。" : "No files selected yet."}</p>
                ) : (
                  mergePaths.map((path) => (
                    <div className="merge-item" key={path}>
                      <span className="merge-item-name" title={path}>
                        {baseName(path)}
                      </span>
                      <button
                        type="button"
                        className="t-icon-btn"
                        onClick={() => setMergePaths((prev) => prev.filter((p) => p !== path))}
                        disabled={busy}
                        aria-label={zh ? "移除" : "Remove"}
                      >
                        ×
                      </button>
                    </div>
                  ))
                )}
              </div>
              <div className="modal-actions">
                <button type="button" className="btn" onClick={() => void pickMergeFiles()} disabled={busy}>
                  {zh ? "添加文件…" : "Add files…"}
                </button>
                <button type="button" className="btn" onClick={() => void pickMergeFolder()} disabled={busy}>
                  {zh ? "添加文件夹…" : "Add folder…"}
                </button>
                <button type="button" className="btn" onClick={() => setMergePaths([])} disabled={busy || mergePaths.length === 0}>
                  {zh ? "清空" : "Clear"}
                </button>
              </div>
            </div>

            <div className="export-section">
              <div className="export-section-title">{zh ? "对齐与输出" : "Alignment & output"}</div>
              <div className="merge-options">
                <div className="t-select-wrap">
                  <span className="t-select-label">{zh ? "对齐方式" : "Align"}</span>
                  <TSelect
                    value={align}
                    disabled={busy}
                    onChange={(v) => setAlign(v === "by_position" ? "by_position" : "union_by_header")}
                    options={[
                      { value: "union_by_header", label: zh ? "按表头并集" : "Union by header" },
                      { value: "by_position", label: zh ? "按列位置" : "By position" },
                    ]}
                  />
                </div>
                <label className="t-check">
                  <input
                    type="checkbox"
                    checked={includeSource}
                    disabled={busy}
                    onChange={(e) => setIncludeSource(e.target.checked)}
                  />
                  <span>{zh ? "追加 _source_file 来源列" : "Add _source_file column"}</span>
                </label>
              </div>
              <div className="merge-dest-row">
                <input
                  className="t-input merge-dest-input"
                  type="text"
                  value={mergeDest}
                  readOnly
                  placeholder={zh ? "选择输出 .csv / .tsv / .xlsx…" : "Choose output .csv / .tsv / .xlsx…"}
                />
                <button type="button" className="btn" onClick={() => void pickMergeDest()} disabled={busy}>
                  {zh ? "选择输出…" : "Choose output…"}
                </button>
              </div>
              <p className="export-note">
                {zh
                  ? "支持混选 CSV / TSV / XLSX；输出 XLSX 自动套用精度锁文本与超 104 万行分卷。"
                  : "Mix CSV / TSV / XLSX; XLSX output keeps text precision locks and splits past 1,048,575 rows."}
              </p>
            </div>
            {mergeResult && !mergeResult.cancelled && (
              <div className="export-section">
                <div className="export-summary">
                  <span>
                    {zh
                      ? `${formatCount(mergeResult.rows)} 行 → ${baseName(mergeResult.path)}${mergeResult.files.length > 1 ? `（${mergeResult.files.length} 个分卷）` : ""}`
                      : `${formatCount(mergeResult.rows)} rows → ${baseName(mergeResult.path)}${mergeResult.files.length > 1 ? ` (${mergeResult.files.length} volumes)` : ""}`}
                  </span>
                  <button type="button" className="btn" onClick={() => openFolder(mergeFolder)}>
                    {zh ? "打开输出文件夹" : "Open output folder"}
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            {!session ? (
              <p className="export-note">
                {zh ? "请先打开一张表，再按列拆表。" : "Open a table first to split it by column."}
              </p>
            ) : (
              <>
                <div className="export-section">
                  <div className="export-section-title">{zh ? "拆分设置" : "Split settings"}</div>
                  <div className="merge-options">
                    <div className="t-select-wrap">
                      <span className="t-select-label">{zh ? "拆分列" : "Split column"}</span>
                      <TSelect
                        value={splitColumn}
                        disabled={busy}
                        onChange={(v) => setSplitColumn(Number(v))}
                        options={columnOptions}
                        ariaLabel={zh ? "拆分列" : "Split column"}
                      />
                    </div>
                    <div className="t-select-wrap">
                      <span className="t-select-label">{zh ? "输出格式" : "Format"}</span>
                      <TSelect
                        value={splitFormat}
                        disabled={busy}
                        onChange={(v) => setSplitFormat(v === "xlsx" ? "xlsx" : "csv")}
                        options={[
                          { value: "csv", label: "CSV" },
                          { value: "xlsx", label: "Excel (.xlsx)" },
                        ]}
                      />
                    </div>
                  </div>
                  <div className="merge-dest-row">
                    <input
                      className="t-input merge-dest-input"
                      type="text"
                      value={outDir}
                      readOnly
                      placeholder={zh ? "选择输出文件夹…" : "Choose output folder…"}
                    />
                    <button type="button" className="btn" onClick={() => void pickOutDir()} disabled={busy}>
                      {zh ? "选择文件夹…" : "Choose folder…"}
                    </button>
                  </div>
                  <p className="export-note">
                    {zh
                      ? `当前表：${session.name} · ${formatCount(session.totalRows)} 行 · ${delimiterLabel(session.delimiter)}。按列值生成独立文件，自动清洗非法文件名；空值行跳过并计数。`
                      : `Current table: ${session.name} · ${formatCount(session.totalRows)} rows · ${delimiterLabel(session.delimiter)}. One file per value, safe filenames, empty rows skipped and counted.`}
                  </p>
                  {splitConfirm && (
                    <div className="export-warning">
                      <p>
                        {zh ? "唯一值超过 500 个，可能生成大量小文件。确认继续拆分？" : "More than 500 unique values may create many small files. Continue anyway?"}
                      </p>
                      <div className="modal-actions">
                        <button type="button" className="btn primary" onClick={() => void runSplit(true)} disabled={busy}>
                          {zh ? "仍然拆分" : "Split anyway"}
                        </button>
                        <button type="button" className="btn" onClick={() => setSplitConfirm(false)} disabled={busy}>
                          {zh ? "取消" : "Cancel"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                {splitResult && !splitResult.cancelled && (
                  <div className="export-section">
                    <div className="export-summary">
                      <span>
                        {zh
                          ? `${splitResult.fileCount} 个文件 · ${formatCount(splitResult.rows)} 行 · 跳过空值 ${formatCount(splitResult.skippedEmpty)}`
                          : `${splitResult.fileCount} files · ${formatCount(splitResult.rows)} rows · skipped empty ${formatCount(splitResult.skippedEmpty)}`}
                      </span>
                      <button type="button" className="btn" onClick={() => openFolder(splitResult.outDir)}>
                        {zh ? "打开输出文件夹" : "Open output folder"}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </>
        )}

        {info && <p className="export-note" role="status">{info}</p>}
        {error && (
          <p className="license-error" role="alert">
            {error}
          </p>
        )}

        <div className="modal-foot">
          <span className="modal-spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {zh ? "关闭" : "Close"}
          </button>
          {mode === "merge" ? (
            <button type="button" className="btn primary" onClick={() => void runMerge()} disabled={busy || mergePaths.length === 0 || !mergeDest}>
              {busy ? (zh ? "合并中…" : "Merging…") : zh ? "开始合并" : "Merge"}
            </button>
          ) : (
            <button
              type="button"
              className="btn primary"
              onClick={() => void runSplit(false)}
              disabled={busy || !session || !outDir}
            >
              {busy ? (zh ? "拆分中…" : "Splitting…") : zh ? "开始拆表" : "Split"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
