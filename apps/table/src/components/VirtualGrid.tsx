import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import type { Lang } from "../i18n";
import type { SearchHit, SessionInfo, SortSpec } from "../types";
import * as api from "../services/api";
import {
  buildTsv,
  clamp,
  computeVisibleColumns,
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
  hiddenCols?: number[];
  colOrder?: number[];
  frozenCols?: number;
  sort?: SortSpec | null;
  onSortClick?: (column: number) => void;
  onRowContextMenu?: (origRow: number, clientX: number, clientY: number) => void;
  rowCount?: number;
  viewKey?: number;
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
  hiddenCols = [],
  colOrder = [],
  frozenCols = 0,
  sort = null,
  onSortClick,
  onRowContextMenu,
  rowCount,
  viewKey = 0,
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
  const cacheKeyRef = useRef<string>("");
  const layoutKeyRef = useRef<string>("");
  const cacheRef = useRef<Map<number, string[]>>(new Map());
  const rowIdsRef = useRef<Map<number, number>>(new Map());
  const blocksLoadingRef = useRef<Map<number, Promise<void>>>(new Map());
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const resizeRef = useRef<{ col: number; startX: number; startW: number } | null>(null);

  const totalRows = rowCount ?? session.totalRows;
  const totalCols = Math.max(1, session.columns);
  const visibleCols = useMemo(() => {
    const cols = computeVisibleColumns(totalCols, hiddenCols, colOrder);
    return cols.length > 0 ? cols : [0];
  }, [totalCols, hiddenCols, colOrder]);
  const viewColCount = visibleCols.length;
  const frozen = clamp(Math.trunc(frozenCols), 0, viewColCount);
  const visibleKey = visibleCols.join(",");

  const gutterW = gutterWidth(totalRows);
  const colWidths = useMemo(() => {
    if (widths.length === viewColCount) return widths;
    const headers = visibleCols.map((c) => session.header[c] ?? "");
    const sampleRows =
      seed && seed.job === session.job && viewKey === 0
        ? seed.rows.map((row) => visibleCols.map((c) => row[c] ?? ""))
        : [];
    return initialColumnWidths(headers, sampleRows);
  }, [widths, viewColCount, visibleCols, session.header, seed, session.job, viewKey]);

  const colOffsets = useMemo(() => {
    const offsets = new Array<number>(viewColCount);
    let acc = 0;
    for (let p = 0; p < viewColCount; p++) {
      offsets[p] = acc;
      acc += colWidths[p] ?? 96;
    }
    return { offsets, total: acc };
  }, [colWidths, viewColCount]);
  const totalDataW = colOffsets.total;
  const frozenW = frozen < viewColCount ? colOffsets.offsets[frozen] : totalDataW;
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

  let endCol = frozen;
  for (let p = frozen; p < viewColCount; p++) {
    if (gutterW + colOffsets.offsets[p] - scroll.left < viewport.w) endCol = p + 1;
    else break;
  }

  const hitSet = useMemo(() => new Set(hits.map((h) => `${h.row}:${h.col}`)), [hits]);

  useEffect(() => {
    const layoutKey = `${session.job}:${visibleKey}`;
    const layoutChanged = layoutKeyRef.current !== layoutKey;
    layoutKeyRef.current = layoutKey;
    const cacheKey = `${session.job}:${viewKey}`;
    const cacheChanged = cacheKeyRef.current !== cacheKey;
    cacheKeyRef.current = cacheKey;
    const jobChanged = jobRef.current !== session.job;
    jobRef.current = session.job;
    const n = viewColCount;
    const headers = visibleCols.map((c) => session.header[c] ?? "");
    const sampleRows =
      seed && seed.job === session.job && viewKey === 0
        ? seed.rows.map((row) => visibleCols.map((c) => row[c] ?? ""))
        : [];
    const initial = initialColumnWidths(headers, sampleRows);
    setWidths((prev) => {
      const next = new Array<number>(n);
      for (let p = 0; p < n; p++) {
        next[p] = !layoutChanged && prev[p] ? prev[p] : initial[p];
      }
      return next;
    });
    if (cacheChanged) {
      cacheRef.current = new Map();
      rowIdsRef.current = new Map();
      blocksLoadingRef.current = new Map();
      setSelection(null);
      setScroll({ top: 0, left: 0 });
      if (scrollRef.current) {
        scrollRef.current.scrollTop = 0;
        scrollRef.current.scrollLeft = 0;
      }
      if (seed && seed.job === session.job && viewKey === 0) {
        seed.rows.forEach((row, i) => {
          cacheRef.current.set(i, row);
          rowIdsRef.current.set(i, i);
        });
      }
      bump();
    }
    if (jobChanged) {
      setSelection(null);
    }
  }, [session.job, session.columns, session.header, seed, viewKey, visibleKey, viewColCount, visibleCols]);

  const loadRange = useCallback(async (start: number, end: number) => {
    const cur = sessionRef.current;
    const job = jobRef.current;
    const key = cacheKeyRef.current;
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
            if (jobRef.current !== job || cacheKeyRef.current !== key) return;
            res.rows.forEach((row, i) => {
              cacheRef.current.set(b + i, row);
              rowIdsRef.current.set(b + i, res.rowIds?.[i] ?? b + i);
            });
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
  }, [firstRow, lastRow, totalRows, session.job, viewKey, loadRange]);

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
    const col = clamp(goto.col, 0, viewColCount - 1);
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
        const viewStart = el.scrollLeft + gutterW + (colWidths[0] ?? 96);
        const viewEnd = el.scrollLeft + el.clientWidth;
        if (leftEdge < viewStart) el.scrollLeft = Math.max(0, leftEdge - gutterW - (colWidths[0] ?? 96));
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
      const colStart = clamp(norm.colStart, 0, viewColCount - 1);
      const maxCols = Math.max(1, Math.floor(MAX_COPY_CELLS / Math.max(1, rowEnd - rowStart + 1)));
      const colEnd = clamp(norm.colEnd, colStart, Math.min(viewColCount - 1, colStart + maxCols - 1));
      const capped = rowEnd < norm.rowEnd || colEnd < norm.colEnd;
      e.preventDefault();
      await loadRange(rowStart, rowEnd);
      const rows: string[][] = [];
      for (let r = rowStart; r <= rowEnd; r++) {
        const src = cacheRef.current.get(r) ?? [];
        const out: string[] = [];
        for (let p = colStart; p <= colEnd; p++) out.push(src[visibleCols[p]] ?? "");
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
  }, [selection, totalRows, viewColCount, visibleCols, zh, loadRange, onToast]);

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

  const onResizeDown = (e: ReactMouseEvent, p: number) => {
    e.preventDefault();
    e.stopPropagation();
    resizeRef.current = { col: p, startX: e.clientX, startW: colWidths[p] };
    const move = (ev: MouseEvent) => {
      const st = resizeRef.current;
      if (!st) return;
      const w = clamp(st.startW + ev.clientX - st.startX, MIN_COL_W, MAX_COL_W);
      setWidths((prev) => {
        const next = prev.length === viewColCount ? [...prev] : [...colWidths];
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

  const headerLabel = (origCol: number) => session.header[origCol] || (zh ? `列 ${origCol + 1}` : `Column ${origCol + 1}`);

  const handleHeaderClick = (origCol: number) => {
    onSortClick?.(origCol);
  };

  const renderSortMark = (origCol: number) => {
    if (!sort || sort.col !== origCol) return null;
    return (
      <span className="t-sort-mark" aria-hidden="true">
        {sort.dir === "asc" ? "↑" : "↓"}
      </span>
    );
  };

  const headerCell = (p: number, origCol: number, sticky: boolean, style: CSSProperties) => {
    const activeProfile = activeProfileColumn === origCol;
    const sorted = sort?.col === origCol;
    return (
      <div
        key={`h-${origCol}`}
        className={`t-head-cell t-head-clickable${sticky ? " t-head-sticky" : ""}${activeProfile ? " t-head-active" : ""}${sorted ? " t-head-sorted" : ""}`}
        style={style}
        role="columnheader"
        aria-sort={sorted ? (sort?.dir === "asc" ? "ascending" : "descending") : "none"}
        onClick={() => handleHeaderClick(origCol)}
        title={zh ? "点击排序：无 → 升序 → 降序" : "Click to sort: none → asc → desc"}
      >
        <span className="t-head-label">{headerLabel(origCol)}</span>
        {renderSortMark(origCol)}
        <button
          type="button"
          className="t-head-profile"
          onClick={(e) => {
            e.stopPropagation();
            onColumnClick?.(origCol);
          }}
          aria-label={zh ? `第 ${origCol + 1} 列统计` : `Profile column ${origCol + 1}`}
          title={zh ? "查看列统计" : "Column stats"}
        >
          Σ
        </button>
        <span
          className="t-col-resizer"
          onMouseDown={(e) => onResizeDown(e, p)}
          onClick={(e) => e.stopPropagation()}
        />
      </div>
    );
  };

  const normSel = selection ? normalizeSelection(selection) : null;

  const renderCell = (r: number, p: number, data: string[] | undefined, sticky: boolean, style: CSSProperties) => {
    const origCol = visibleCols[p];
    const selected = normSel ? isCellSelected(normSel, r, p) : false;
    const hit = hitSet.has(`${r}:${origCol}`);
    return (
      <div
        key={`c-${p}`}
        className={`t-cell${sticky ? " t-cell-sticky" : ""}${selected ? " t-cell-sel" : ""}${hit ? " t-cell-hit" : ""}`}
        style={style}
        role="gridcell"
        aria-colindex={p + 1}
        onMouseDown={(e) => cellMouseDown(e, r, p)}
        onMouseEnter={() => cellMouseEnter(r, p)}
      >
        {data ? (data[origCol] ?? "") : <span className="t-skel" />}
      </div>
    );
  };

  const frozenStyle = (p: number) => ({
    left: gutterW + colOffsets.offsets[p],
    width: colWidths[p],
  });

  const rows: ReactNode[] = [];
  for (let r = firstRow; r <= lastRow && totalRows > 0; r++) {
    const data = cacheRef.current.get(r);
    const top = r * ROW_H - logicalTop;
    const origRow = rowIdsRef.current.get(r) ?? r;
    rows.push(
      <div
        key={r}
        className={`t-row${r % 2 === 1 ? " t-row-alt" : ""}`}
        style={{ top, width: totalWidth, height: ROW_H }}
        role="row"
        aria-rowindex={r + 1}
        onContextMenu={(e) => {
          if (!onRowContextMenu) return;
          e.preventDefault();
          onRowContextMenu(origRow, e.clientX, e.clientY);
        }}
      >
        <div className="t-gutter" role="rowheader" style={{ width: gutterW }}>
          {formatCount(r + 1)}
        </div>
        {frozen > 0 && renderCell(r, 0, data, true, { left: gutterW, width: colWidths[0] })}
        {frozen > 1 &&
          visibleCols.slice(1, frozen).map((_origCol, idx) => {
            const p = idx + 1;
            return renderCell(r, p, data, true, frozenStyle(p));
          })}
        <div className="t-cell-track" style={{ width: Math.max(0, totalDataW - frozenW) }}>
          {visibleCols.slice(frozen, endCol).map((_origCol, idx) => {
            const p = frozen + idx;
            return renderCell(r, p, data, false, {
              left: colOffsets.offsets[p] - frozenW,
              width: colWidths[p],
            });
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
        aria-colcount={viewColCount}
        tabIndex={0}
      >
        <div className="t-sizer" style={{ height: sizerH, width: totalWidth }}>
          <div className="t-header" style={{ height: HEADER_H, width: totalWidth }} role="row">
            <div className="t-head-gutter" style={{ width: gutterW }} />
            {frozen > 0 &&
              (() => {
                const origCol = visibleCols[0];
                const activeProfile = activeProfileColumn === origCol;
                const sorted = sort?.col === origCol;
                return (
                  <div
                    className={`t-head-cell t-head-sticky t-head-clickable${activeProfile ? " t-head-active" : ""}${sorted ? " t-head-sorted" : ""}`}
                    style={{ left: gutterW, width: colWidths[0] }}
                    role="columnheader"
                    aria-sort={sorted ? (sort?.dir === "asc" ? "ascending" : "descending") : "none"}
                    onClick={() => handleHeaderClick(origCol)}
                    title={zh ? "点击排序：无 → 升序 → 降序" : "Click to sort: none → asc → desc"}
                  >
                    <span className="t-head-label">{headerLabel(origCol)}</span>
                    {renderSortMark(origCol)}
                    <button
                      type="button"
                      className="t-head-profile"
                      onClick={(e) => {
                        e.stopPropagation();
                        onColumnClick?.(origCol);
                      }}
                      aria-label={zh ? `第 ${origCol + 1} 列统计` : `Profile column ${origCol + 1}`}
                      title={zh ? "查看列统计" : "Column stats"}
                    >
                      Σ
                    </button>
                    <span
                      className="t-col-resizer"
                      onMouseDown={(e) => onResizeDown(e, 0)}
                      onClick={(e) => e.stopPropagation()}
                    />
                  </div>
                );
              })()}
            {frozen > 1 &&
              visibleCols.slice(1, frozen).map((origCol, idx) => {
                const p = idx + 1;
                return headerCell(p, origCol, true, frozenStyle(p));
              })}
            <div className="t-head-track" style={{ width: Math.max(0, totalDataW - frozenW) }}>
              {visibleCols.slice(frozen, endCol).map((origCol, idx) => {
                const p = frozen + idx;
                return headerCell(p, origCol, false, {
                  left: colOffsets.offsets[p] - frozenW,
                  width: colWidths[p],
                });
              })}
            </div>
          </div>
          <div className="t-rows-layer" style={{ width: totalWidth }}>
            {rows}
          </div>
        </div>
      </div>
      {totalRows === 0 && session.complete && (
        <div className="t-grid-empty">
          {rowCount !== undefined && rowCount !== session.totalRows
            ? (zh ? "当前筛选没有匹配的行。" : "No rows match the current view.")
            : (zh ? "这个文件只有表头，没有数据行。" : "This file only has a header and no data rows.")}
        </div>
      )}
    </div>
  );
}
