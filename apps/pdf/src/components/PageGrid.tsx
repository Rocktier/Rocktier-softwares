import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { useT } from '../i18n';
import { getCached, getRender } from '../services/renderCache';
import type { PageInfo, RenderedPage } from '../types';
import { devicePixelRatioCapped } from '../utils';
import { useInView } from '../hooks/useInView';
import {
  GRID_GAP,
  GRID_LABEL_H,
  gridCellWidth,
  gridColumns,
  gridRowHeight,
  gridWindow,
} from '../services/thumbLayout';

/* 全画布页面网格 —— 和左栏缩略图同一批渲染缓存，只是换了排布与交互。
 *
 * 左栏是「读文档时的定位条」（点一下跳到那页）；网格是「管页面时的工作台」
 * （点一下只是选中，真正跳页交给双击）。因此这里的选择语义必须不同：
 * 单击 = 加入/移出选区，Shift+单击 = 从上次落点连成一段，双击 = 退出网格去读。
 *
 * 几何全部来自 thumbLayout 的纯函数（闸门 tests/thumbLayout.test.mjs）；
 * CSS 只管颜色与排版，尺寸一律写成 inline style，避免常量和样式表两处各说一遍。
 */

/** 网格渲染位图的设备像素上限：宽窗口下格子能到 ~480 CSS px，全按 2x 要 960 px，
 *  单张就顶到主视图的开销，还会把 160 条目的渲染缓存冲干净。取个够用的中间值。 */
const GRID_RENDER_MAX_PX = 512;
/** 位图宽度按 32 px 分桶：拖动窗口时格子连续变宽，不分桶会让缓存键一路狂增。 */
const GRID_PX_BUCKET = 32;

interface PageGridProps {
  pages: PageInfo[];
  revision: number;
  current: number;
  selected: number[];
  onToggle: (index: number) => void;
  onRange: (from: number, to: number) => void;
  onOpen: (index: number) => void;
  onMove: (from: number, to: number) => void;
  onSelectAll: () => void;
  onClear: () => void;
  onExit: () => void;
}

export function PageGrid({
  pages,
  revision,
  current,
  selected,
  onToggle,
  onRange,
  onOpen,
  onMove,
  onSelectAll,
  onClear,
  onExit,
}: PageGridProps) {
  const t = useT();
  const scrollRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<number | null>(null);
  const [box, setBox] = useState({ top: 0, w: 0, h: 0 });
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setBox({ top: el.scrollTop, w: el.clientWidth, h: el.clientHeight });
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, []);

  const cols = gridColumns(box.w);
  const cellW = gridCellWidth(box.w, cols);
  const rowH = gridRowHeight(cellW);
  const win = useMemo(
    () => gridWindow(box.top, box.h, pages.length, cols, cellW),
    [box.top, box.h, pages.length, cols, cellW],
  );

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const pick = useCallback(
    (position: number, shiftKey: boolean) => {
      const anchor = anchorRef.current;
      if (shiftKey && anchor !== null) {
        onRange(Math.min(anchor, position), Math.max(anchor, position));
      } else {
        onToggle(position);
        anchorRef.current = position;
      }
    },
    [onRange, onToggle],
  );

  // 不做「revision 变化就回到顶部」：旋转、压平都会 bump revision，
  // 那会把用户正在看的位置弹走。换文档时超出内容的 scrollTop 由浏览器自己夹回。

  const cells = [];
  for (let row = win.startRow; row <= win.endRow; row += 1) {
    const from = row * cols;
    const to = Math.min(from + cols, pages.length) - 1;
    const rowItems = [];
    for (let position = from; position <= to; position += 1) {
      const page = pages[position];
      rowItems.push(
        <Cell
          key={`${revision}:${page.index}`}
          page={page}
          position={position}
          revision={revision}
          cellW={cellW}
          boxH={rowH - GRID_LABEL_H}
          active={position === current}
          selected={selectedSet.has(position)}
          dragging={dragIndex === position}
          onPick={pick}
          onOpen={onOpen}
          onDragStart={() => setDragIndex(position)}
          onDragEnd={() => setDragIndex(null)}
          onDrop={(e) => {
            e.preventDefault();
            if (dragIndex !== null && dragIndex !== position) onMove(dragIndex, position);
            setDragIndex(null);
          }}
        />,
      );
    }
    cells.push(
      <div
        key={`row:${row}`}
        className="grid-row"
        style={{ height: rowH, gap: GRID_GAP, marginBottom: row === win.endRow ? 0 : GRID_GAP }}
      >
        {rowItems}
      </div>,
    );
  }

  return (
    <div className="grid-wrap" role="group" aria-label={t('grid.title')}>
      <div className="grid-bar">
        <span className="grid-title">
          {t('rail.pages')} · {pages.length}
        </span>
        {selected.length > 0 ? (
          <span className="grid-count">{t('grid.selected', { count: selected.length })}</span>
        ) : (
          <span className="grid-hint">{t('grid.hint')}</span>
        )}
        <span className="grid-bar-spacer" />
        <button type="button" className="grid-btn" onClick={onSelectAll} disabled={pages.length === 0}>
          {t('grid.all')}
        </button>
        <button type="button" className="grid-btn" onClick={onClear} disabled={selected.length === 0}>
          {t('grid.none')}
        </button>
        <button type="button" className="grid-btn" onClick={onExit}>
          {t('grid.exit')}
        </button>
      </div>
      <div ref={scrollRef} className="grid">
        {win.topH > 0 ? <div className="grid-spacer" style={{ height: win.topH }} /> : null}
        {cells}
        {win.botH > 0 ? <div className="grid-spacer" style={{ height: win.botH }} /> : null}
      </div>
    </div>
  );
}

interface CellProps {
  page: PageInfo;
  position: number;
  revision: number;
  cellW: number;
  boxH: number;
  active: boolean;
  selected: boolean;
  dragging: boolean;
  onPick: (position: number, shiftKey: boolean) => void;
  onOpen: (position: number) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDrop: (e: DragEvent) => void;
}

function Cell({
  page,
  position,
  revision,
  cellW,
  boxH,
  active,
  selected,
  dragging,
  onPick,
  onOpen,
  onDragStart,
  onDragEnd,
  onDrop,
}: CellProps) {
  const t = useT();
  const { ref, inView } = useInView<HTMLButtonElement>('300px');
  const [rendered, setRendered] = useState<RenderedPage | null>(null);

  const px = Math.min(
    GRID_RENDER_MAX_PX,
    Math.ceil((cellW * devicePixelRatioCapped()) / GRID_PX_BUCKET) * GRID_PX_BUCKET,
  );

  useEffect(() => {
    if (!inView) return;
    const cached = getCached(page.index, px);
    if (cached) {
      setRendered(cached);
      return;
    }
    let alive = true;
    setRendered(null);
    getRender(page.index, px)
      .then((p) => {
        if (alive) setRendered(p);
      })
      .catch((err) => {
        console.error(`render_page (grid) failed (page ${page.index}, width ${px})`, err);
      });
    return () => {
      alive = false;
    };
  }, [inView, page.index, px, revision]);

  // 占位块按页面真实比例撑形，滚动时不会出现「全部一样高、图来了才跳」。
  const swapped = page.rotation === 90 || page.rotation === 270;
  const dispW = swapped ? page.height : page.width;
  const dispH = swapped ? page.width : page.height;
  const ratio = dispH / Math.max(dispW, 1);
  const phW = Math.min(cellW, boxH / Math.max(ratio, 0.01));
  const phH = Math.min(boxH, phW * ratio);

  return (
    <button
      ref={ref}
      type="button"
      className={`grid-cell${active ? ' active' : ''}${selected ? ' selected' : ''}`}
      style={{ width: cellW, opacity: dragging ? 0.4 : 1 }}
      aria-pressed={selected}
      aria-label={`${t('rail.page')} ${position + 1}`}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
      onClick={(e) => onPick(position, e.shiftKey)}
      onDoubleClick={() => onOpen(position)}
    >
      <span className="grid-box" style={{ height: boxH }}>
        {rendered ? (
          <img className="grid-img" src={rendered.dataUrl} alt="" draggable={false} />
        ) : (
          <span className="grid-canvas loading" style={{ width: phW, height: phH }} />
        )}
        {selected ? <span className="thumb-badge">✓</span> : null}
      </span>
      <span className="grid-label" style={{ height: GRID_LABEL_H }}>
        {position + 1}
      </span>
    </button>
  );
}
