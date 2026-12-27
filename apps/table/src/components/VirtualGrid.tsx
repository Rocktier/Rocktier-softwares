import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import type { Lang } from "../i18n";
import type { SearchHit, SessionInfo } from "../types";
import * as api from "../services/api";
import {
  buildTsv,
  clamp,
  formatCount,
  gutterWidth,
  initialColumnWidths,
  isCellSelected,
  normalizeSelection,
  type CellSelection,
} from "../lib/table-utils";

const ROW_H = 28;
const HEADER_H = 28;
const MAX_SCROLL_H = 20_000_000;
const BLOCK = 200;
const MAX_COPY_ROWS = 10_000;
const MAX_COPY_CELLS = 200_000;
const MIN_COL_W = 64;
const MAX_COL_W = 480;

export interface GotoTarget {
  row: number;
  col: number;
  nonce: number;
}

interface VirtualGridProps {
  lang: Lang;
  session: SessionInfo;
  seed: { job: number; rows: string[][] } | null;
  goto: GotoTarget | null;
  hits: SearchHit[];
  onTopRowChange: (row: number) => void;
  onToast: (message: string) => void;
  onColumnClick?: (column: number) => void;
  activeProfileColumn?: number | null;
}

export function VirtualGrid({
  lang,
  session,
  seed,
  goto,
  hits,
  onTopRowChange,
  onToast,
  onColumnClick,
  activeProfileColumn = null,
}: VirtualGridProps) {
  const zh = lang === "zh";
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ w: 900, h: 600 });
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const rafRef = useRef(0);
  const pendingScrollRef = useRef<{ top: number; left: number } | null>(null);
  const [selection, setSelection] = useState<CellSelection | null>(null);
  const draggingRef = useRef(false);
  const [widths, setWidths] = useState<number[]>([]);
  const jobRef = useRef<number>(-1);
  const cacheRef = useRef<Map<number, string[]>>(new Map());
  const blocksLoadingRef = useRef<Map<number, Promise<void>>>(new Map());
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const resizeRef = useRef<{ col: number; startX: number; startW: number } | null>(null);

  const totalRows = session.totalRows;
  const totalCols = Math.max(1, session.columns);
  const gutterW = gutterWidth(totalRows);
  const colWidths = useMemo(() => {
    if (widths.length === totalCols) return widths;
    const sampleRows = seed && seed.job === session.job ? seed.rows : [];
    return initialColumnWidths(
      Array.from({ length: totalCols }, (_, c) => session.header[c] ?? ""),
      sampleRows,
    );
  }, [widths, totalCols, session.header, seed, session.job]);

  const colOffsets = useMemo(() => {
    const offsets = new Array<number>(totalCols);
    let acc = 0;
    for (let c = 0; c < totalCols; c++) {
      offsets[c] = acc;
      acc += colWidths[c];
    }
    return { offsets, total: acc };
  }, [colWidths, totalCols]);
  const totalDataW = colOffsets.total;
  const totalWidth = gutterW + totalDataW;

  const contentH = totalRows * ROW_H;
  const scaled = contentH + HEADER_H > MAX_SCROLL_H;
  const sizerH = Math.max(HEADER_H, Math.min(contentH + HEADER_H, MAX_SCROLL_H));
  const maxScroll = Math.max(1, sizerH - viewport.h);
  const logicalMax = Math.max(0, contentH - Math.max(0, viewport.h - HEADER_H));
  const logicalTop = scaled
    ? Math.min(contentH, (scroll.top / maxScroll) * Math.min(contentH, logicalMax))
    : Math.min(contentH, Math.max(0, scroll.top));

  const firstRow = totalRows > 0 ? clamp(Math.floor(logicalTop / ROW_H) - 3, 0, totalRows - 1) : 0;
  const lastRow =
    totalRows > 0
      ? clamp(Math.floor((logicalTop + Math.max(0, viewport.h - HEADER_H)) / ROW_H) + 3, 0, totalRows - 1)
      : -1;

  let endCol = 0;
  for (let c = 1; c < totalCols; c++) {
    if (gutterW + colOffsets.offsets[c] - scroll.left < viewport.w) endCol = c;
    else break;
  }

  const hitSet = useMemo(() => new Set(hits.map((h) => `${h.row}:${h.col}`)), [hits]);

  useEffect(() => {
    const jobChanged = jobRef.current !== session.job;
    jobRef.current = session.job;
    const n = Math.max(1, session.columns);
    const sampleRows = seed && seed.job === session.job ? seed.rows : [];
    const headers = Array.from({ length: n }, (_, c) => session.header[c] ?? "");
    const initial = initialColumnWidths(headers, sampleRows);
    setWidths((prev) => {
      const next = new Array<number>(n);
      for (let c = 0; c < n; c++) {
        next[c] = !jobChanged && prev[c] ? prev[c] : initial[c];
      }
      return next;
    });
    if (jobChanged) {
      cacheRef.current = new Map();
      blocksLoadingRef.current = new Map();
      setSelection(null);
      setScroll({ top: 0, left: 0 });
      if (scrollRef.current) {
        scrollRef.current.scrollTop = 0;
        scrollRef.current.scrollLeft = 0;
      }
      if (seed && seed.job === session.job) {
        seed.rows.forEach((row, i) => cacheRef.current.set(i, row));
      }
      bump();
    }
  }, [session.job, session.columns, session.header, seed]);

  const loadRange = useCallback(async (start: number, end: number) => {
    const cur = sessionRef.current;
    const job = jobRef.current;
    const last = Math.min(cur.totalRows - 1, end);
    const first = Math.max(0, start);
    if (first > last) return;
    const tasks: Promise<void>[] = [];
    for (let b = Math.floor(first / BLOCK) * BLOCK; b <= last; b += BLOCK) {
      if (cacheRef.current.has(b)) continue;
      let p = blocksLoadingRef.current.get(b);
      if (!p) {
        p = api
          .getRows(b, BLOCK)
          .then((res) => {
            if (jobRef.current !== job) return;
            res.rows.forEach((row, i) => cacheRef.current.set(b + i, row));
            bump();
          })
          .catch(() => {})
          .finally(() => {
            blocksLoadingRef.current.delete(b);
          });
        blocksLoadingRef.current.set(b, p);
      }
      tasks.push(p);
    }
    if (tasks.length > 0) await Promise.all(tasks);
  }, []);

  useEffect(() => {
    if (totalRows === 0) return;
    const start = Math.max(0, firstRow - 20);
    const end = Math.min(totalRows - 1, lastRow + 20);
    void loadRange(start, end);
  }, [firstRow, lastRow, totalRows, session.job, loadRange]);

  useEffect(() => {
    onTopRowChange(firstRow);
  }, [firstRow, onTopRowChange]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setViewport({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    pendingScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const p = pendingScrollRef.current;
      if (p) setScroll({ top: p.top, left: p.left });
    });
  };

  useEffect(() => {
    if (!goto) return;
    const row = clamp(goto.row, 0, Math.max(0, totalRows - 1));
    const col = clamp(goto.col, 0, totalCols - 1);
    setSelection({ anchor: { row, col }, focus: { row, col } });
    const el = scrollRef.current;
    if (el) {
      const targetLogical = row * ROW_H;
      const nextTop = scaled
        ? logicalMax > 0
          ? (Math.min(targetLogical, logicalMax) / logicalMax) * maxScroll
          : 0
        : targetLogical;
      el.scrollTop = Math.max(0, nextTop);
      if (col > 0) {
        const leftEdge = colOffsets.offsets[col];
        const rightEdge = leftEdge + colWidths[col];
        const viewStart = el.scrollLeft + gutterW + colWidths[0];
        const viewEnd = el.scrollLeft + el.clientWidth;
        if (leftEdge < viewStart) el.scrollLeft = Math.max(0, leftEdge - gutterW - colWidths[0]);
        else if (rightEdge > viewEnd) el.scrollLeft = rightEdge - el.clientWidth + gutterW;
      } else {
        el.scrollLeft = 0;
      }
      pendingScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
      setScroll({ top: el.scrollTop, left: el.scrollLeft });
    }
    if (totalRows > 0) void loadRange(Math.max(0, row - 20), Math.min(totalRows - 1, row + 20));
    // goto.nonce 每次跳转递增，只需响应新请求。
  }, [goto?.nonce]);

  useEffect(() => {
    const up = () => {
      draggingRef.current = false;
    };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "c") return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) return;
      }
      if (!selection || totalRows === 0) return;
      const norm = normalizeSelection(selection);
      const rowStart = clamp(norm.rowStart, 0, totalRows - 1);
      const rowEnd = clamp(norm.rowEnd, rowStart, Math.min(totalRows - 1, rowStart + MAX_COPY_ROWS - 1));
      const colStart = clamp(norm.colStart, 0, totalCols - 1);
      const maxCols = Math.max(1, Math.floor(MAX_COPY_CELLS / Math.max(1, rowEnd - rowStart + 1)));
      const colEnd = clamp(norm.colEnd, colStart, Math.min(totalCols - 1, colStart + maxCols - 1));
      const capped = rowEnd < norm.rowEnd || colEnd < norm.colEnd;
      e.preventDefault();
      await loadRange(rowStart, rowEnd);
      const rows: string[][] = [];
      for (let r = rowStart; r <= rowEnd; r++) {
        const src = cacheRef.current.get(r) ?? [];
        const out: string[] = [];
        for (let c = colStart; c <= colEnd; c++) out.push(src[c] ?? "");
        rows.push(out);
      }
      const text = buildTsv(rows);
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        ok = false;
      }
      if (!ok) {
        try {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          ok = document.execCommand("copy");
          document.body.removeChild(ta);
        } catch {
          ok = false;
        }
      }
      const count = `${rows.length} × ${colEnd - colStart + 1}`;
      onToast(
        ok
          ? zh
            ? `已复制 ${count}${capped ? "（已截断）" : ""}`
            : `Copied ${count}${capped ? " (truncated)" : ""}`
          : zh ? "复制失败" : "Copy failed",
      );
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, totalRows, totalCols, zh, loadRange, onToast]);

  const cellMouseDown = (e: ReactMouseEvent, row: number, col: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    draggingRef.current = true;
    setSelection((prev) =>
      e.shiftKey && prev ? { anchor: prev.anchor, focus: { row, col } } : { anchor: { row, col }, focus: { row, col } },
    );
  };

  const cellMouseEnter = (row: number, col: number) => {
    if (!draggingRef.current) return;
    setSelection((prev) => (prev ? { anchor: prev.anchor, focus: { row, col } } : prev));
  };

  const onResizeDown = (e: ReactMouseEvent, col: number) => {
    e.preventDefault();
    e.stopPropagation();
    resizeRef.current = { col, startX: e.clientX, startW: colWidths[col] };
    const move = (ev: MouseEvent) => {
      const st = resizeRef.current;
      if (!st) return;
      const w = clamp(st.startW + ev.clientX - st.startX, MIN_COL_W, MAX_COL_W);
      setWidths((prev) => {
        const next = prev.length === totalCols ? [...prev] : [...colWidths];
        next[st.col] = w;
        return next;
      });
    };
    const up = () => {
      resizeRef.current = null;
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const normSel = selection ? normalizeSelection(selection) : null;
  const headerLabel = (c: number) => session.header[c] || (zh ? `列 ${c + 1}` : `Column ${c + 1}`);

  const rows: ReactNode[] = [];
  for (let r = firstRow; r <= lastRow && totalRows > 0; r++) {
    const data = cacheRef.current.get(r);
    const top = r * ROW_H - logicalTop;
    const sel0 = normSel ? isCellSelected(normSel, r, 0) : false;
    const hit0 = hitSet.has(`${r}:0`);
    rows.push(
      <div
        key={r}
        className={`t-row${r % 2 === 1 ? " t-row-alt" : ""}`}
        style={{ top, width: totalWidth, height: ROW_H }}
        role="row"
        aria-rowindex={r + 1}
      >
        <div className="t-gutter" role="rowheader" style={{ width: gutterW }}>
          {formatCount(r + 1)}
        </div>
        <div
          className={`t-cell t-cell-sticky${sel0 ? " t-cell-sel" : ""}${hit0 ? " t-cell-hit" : ""}`}
          style={{ left: gutterW, width: colWidths[0] }}
          role="gridcell"
          aria-colindex={1}
          onMouseDown={(e) => cellMouseDown(e, r, 0)}
          onMouseEnter={() => cellMouseEnter(r, 0)}
        >
          {data ? (data[0] ?? "") : <span className="t-skel" />}
        </div>
        <div className="t-cell-track" style={{ width: Math.max(0, totalDataW - colWidths[0]) }}>
          {Array.from({ length: endCol }, (_, i) => i + 1).map((c) => {
            const selected = normSel ? isCellSelected(normSel, r, c) : false;
            const hit = hitSet.has(`${r}:${c}`);
            return (
              <div
                key={c}
                className={`t-cell${selected ? " t-cell-sel" : ""}${hit ? " t-cell-hit" : ""}`}
                style={{ left: colOffsets.offsets[c] - colWidths[0], width: colWidths[c] }}
                role="gridcell"
                aria-colindex={c + 1}
                onMouseDown={(e) => cellMouseDown(e, r, c)}
                onMouseEnter={() => cellMouseEnter(r, c)}
              >
                {data ? (data[c] ?? "") : <span className="t-skel" />}
              </div>
            );
          })}
        </div>
      </div>,
    );
  }

  return (
    <div className="t-grid">
      <div
        ref={scrollRef}
        className="t-grid-scroll"
        onScroll={handleScroll}
        role="grid"
        aria-rowcount={totalRows}
        aria-colcount={totalCols}
        tabIndex={0}
      >
        <div className="t-sizer" style={{ height: sizerH, width: totalWidth }}>
          <div className="t-header" style={{ height: HEADER_H, width: totalWidth }} role="row">
            <div className="t-head-gutter" style={{ width: gutterW }} />
            <div
              className={`t-head-cell t-head-sticky t-head-clickable${activeProfileColumn === 0 ? " t-head-active" : ""}`}
              style={{ left: gutterW, width: colWidths[0] }}
              role="columnheader"
              onClick={() => onColumnClick?.(0)}
              title={zh ? "点击查看列统计" : "Click to profile this column"}
            >
              <span className="t-head-label">{headerLabel(0)}</span>
              <span
                className="t-col-resizer"
                onMouseDown={(e) => onResizeDown(e, 0)}
                onClick={(e) => e.stopPropagation()}
              />
            </div>
            <div className="t-head-track" style={{ width: Math.max(0, totalDataW - colWidths[0]) }}>
              {Array.from({ length: endCol }, (_, i) => i + 1).map((c) => (
                <div
                  key={c}
                  className={`t-head-cell t-head-clickable${activeProfileColumn === c ? " t-head-active" : ""}`}
                  style={{ left: colOffsets.offsets[c] - colWidths[0], width: colWidths[c] }}
                  role="columnheader"
                  onClick={() => onColumnClick?.(c)}
                  title={zh ? "点击查看列统计" : "Click to profile this column"}
                >
                  <span className="t-head-label">{headerLabel(c)}</span>
                  <span
                    className="t-col-resizer"
                    onMouseDown={(e) => onResizeDown(e, c)}
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
              ))}
            </div>
          </div>
          <div className="t-rows-layer" style={{ width: totalWidth }}>
            {rows}
          </div>
        </div>
      </div>
      {totalRows === 0 && session.complete && (
        <div className="t-grid-empty">{zh ? "这个文件只有表头，没有数据行。" : "This file only has a header and no data rows."}</div>
      )}
    </div>
  );
}
