import { useEffect, useRef, useState } from "react";
import type { Lang } from "../i18n";
import type { SearchHit } from "../types";
import * as api from "../services/api";
import { describeError } from "../lib/errors";
import { formatCount } from "../lib/table-utils";

interface FindBarProps {
  lang: Lang;
  getFromRow: () => number;
  onClose: () => void;
  onGoTo: (row: number, col: number) => void;
  onHitsChange: (hits: SearchHit[]) => void;
  onError: (message: string) => void;
}

export function FindBar({ lang, getFromRow, onClose, onGoTo, onHitsChange, onError }: FindBarProps) {
  const zh = lang === "zh";
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [pos, setPos] = useState(-1);
  const [scanned, setScanned] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const genRef = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    return () => {
      genRef.current += 1;
      api.cancelSearch().catch(() => {});
    };
  }, []);

  const runFind = async (startRow: number, jumpFirst: boolean) => {
    const q = query.trim();
    if (!q) return;
    const gen = ++genRef.current;
    setBusy(true);
    try {
      const res = await api.findCells(q, startRow, caseSensitive);
      if (gen !== genRef.current) return;
      if (res.cancelled) {
        setBusy(false);
        return;
      }
      setHits(res.hits);
      onHitsChange(res.hits);
      setScanned(res.scannedRows);
      setTruncated(!res.complete);
      if (res.hits.length > 0) {
        const idx = jumpFirst ? 0 : res.hits.length - 1;
        setPos(idx);
        onGoTo(res.hits[idx].row, res.hits[idx].col);
      } else {
        setPos(-1);
      }
    } catch (e) {
      if (gen === genRef.current) onError(describeError(e, lang));
    } finally {
      if (gen === genRef.current) setBusy(false);
    }
  };

  const submit = () => {
    if (busy) return;
    void runFind(getFromRow(), true);
  };

  const next = () => {
    if (busy || hits.length === 0) return;
    if (pos + 1 < hits.length) {
      const idx = pos + 1;
      setPos(idx);
      onGoTo(hits[idx].row, hits[idx].col);
    } else if (truncated || hits.length >= 500) {
      const last = hits[hits.length - 1];
      void runFind(last.row + 1, true);
    } else {
      setPos(0);
      onGoTo(hits[0].row, hits[0].col);
    }
  };

  const prev = () => {
    if (busy || hits.length === 0) return;
    const idx = pos > 0 ? pos - 1 : hits.length - 1;
    setPos(idx);
    onGoTo(hits[idx].row, hits[idx].col);
  };

  const cancel = () => {
    genRef.current += 1;
    api.cancelSearch().catch(() => {});
    setBusy(false);
  };

  return (
    <div className="t-findbar" role="search">
      <input
        ref={inputRef}
        className="t-input t-find-input"
        type="text"
        value={query}
        placeholder={zh ? "在当前表中查找…" : "Find in this table…"}
        onChange={(e) => {
          setQuery(e.target.value);
          setHits([]);
          setPos(-1);
          onHitsChange([]);
          setScanned(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) next();
            else submit();
          } else if (e.key === "Escape") {
            onClose();
          }
        }}
      />
      <label className="t-check">
        <input
          type="checkbox"
          checked={caseSensitive}
          onChange={(e) => {
            setCaseSensitive(e.target.checked);
            setHits([]);
            setPos(-1);
            onHitsChange([]);
          }}
        />
        <span>{zh ? "区分大小写" : "Match case"}</span>
      </label>
      <button type="button" className="t-btn t-primary" onClick={submit} disabled={busy || !query.trim()}>
        {zh ? "查找" : "Find"}
      </button>
      {busy ? (
        <button type="button" className="t-btn" onClick={cancel}>
          {zh ? "取消" : "Cancel"}
        </button>
      ) : (
        <>
          <button type="button" className="t-btn" onClick={prev} disabled={hits.length === 0}>
            {zh ? "上一个" : "Prev"}
          </button>
          <button type="button" className="t-btn" onClick={next} disabled={hits.length === 0}>
            {zh ? "下一个" : "Next"}
          </button>
        </>
      )}
      <span className="t-find-info t-status-num">
        {hits.length > 0
          ? zh
            ? `第 ${pos >= 0 ? pos + 1 : 1} / ${formatCount(hits.length)} 处${truncated ? "+" : ""} · 已扫 ${formatCount(scanned)} 行`
            : `${pos >= 0 ? pos + 1 : 1} of ${formatCount(hits.length)}${truncated ? "+" : ""} · scanned ${formatCount(scanned)} rows`
          : scanned > 0
            ? zh
              ? `无匹配 · 已扫 ${formatCount(scanned)} 行`
              : `No matches · scanned ${formatCount(scanned)} rows`
            : ""}
      </span>
      <button type="button" className="t-icon-btn" onClick={onClose} aria-label={zh ? "关闭查找" : "Close find"}>
        ✕
      </button>
    </div>
  );
}
