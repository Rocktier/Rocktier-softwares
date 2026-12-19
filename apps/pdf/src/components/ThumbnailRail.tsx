import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { useT } from '../i18n';
import { IconGrid } from './Logo';
import { getCached, getRender } from '../services/renderCache';
import type { PageInfo, RenderedPage } from '../types';
import { devicePixelRatioCapped, displaySize } from '../utils';
import { useInView } from '../hooks/useInView';
import { computePageWindow } from '../services/viewportWindow';
import { thumbHeight, THUMB_CSS_WIDTH } from '../services/thumbLayout';

// ── 视口窗口化（百页文档不整挂）─────────────────────────────
// `.rail` 是滚动容器（overflow-y:auto），`.rail` 上 padding:12px 0。
// thumb 之间无间隙（gap:0）；每个 thumb 高度由 thumbLayout.thumbHeight 估算。
const RAIL_GAP = 0;
const RAIL_PAD_TOP = 12;
const RAIL_MARGIN = 3; // 高度估算有误差，缓冲略大

interface ThumbnailRailProps {
  pages: PageInfo[];
  revision: number;
  current: number;
  selected: number[];
  onSelect: (index: number) => void;
  onMove: (from: number, to: number) => void;
  /** 切到全画布网格视图；不给这个回调时（如窄窗）按钮不出现。 */
  onGridView?: () => void;
}

export function ThumbnailRail({
  pages,
  revision,
  current,
  selected,
  onSelect,
  onMove,
  onGridView,
}: ThumbnailRailProps) {
  const t = useT();
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(0);
  const [headerH, setHeaderH] = useState(0);

  // 每 thumb 高度 + 累计偏移。
  const layout = useMemo(() => {
    const items: { off: number; h: number }[] = [];
    let acc = 0;
    for (const p of pages) {
      const h = thumbHeight(p);
      items.push({ off: acc, h });
      acc += h;
    }
    return { items, total: acc };
  }, [pages]);

  // 跟踪 .rail 滚动与视口高度。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      setScrollTop(el.scrollTop);
      setViewH(el.clientHeight);
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, []);

  // 测量 header 高度（随 i18n 变化）。
  useEffect(() => {
    if (headerRef.current) setHeaderH(headerRef.current.offsetHeight);
  }, [t, pages.length]);

  // 窗口化区间（gap:0，padTop=rail padding + header）。
  const win = useMemo(
    () =>
      computePageWindow(
        layout,
        scrollTop,
        viewH,
        { margin: RAIL_MARGIN, gap: RAIL_GAP, padTop: RAIL_PAD_TOP + headerH },
        300,
      ),
    [layout, scrollTop, viewH, headerH],
  );

  // 当前页 thumb 必须可见：current 变化且不在窗口时，把 .rail 滚到它。
  // （Thumb 自身的 active scrollIntoView 兜底，但只有挂载后才生效。）
  useEffect(() => {
    const el = scrollRef.current;
    const item = layout.items[current];
    if (!el || !item) return;
    const contentY = RAIL_PAD_TOP + headerH + item.off;
    const thumbBottom = contentY + item.h;
    const viewTop = el.scrollTop;
    const viewBottom = viewTop + el.clientHeight;
    if (thumbBottom > viewBottom) el.scrollTop = thumbBottom - el.clientHeight;
    else if (contentY < viewTop) el.scrollTop = contentY;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, layout, headerH]);

  const children = [];
  if (win.start > 0 && win.topH > 0) {
    children.push(<div key="rail-top-spacer" className="rail-spacer" style={{ height: win.topH }} />);
  }
  for (let position = win.start; position <= win.end; position += 1) {
    const page = pages[position];
    children.push(
      <Thumb
        key={`${revision}:${page.index}`}
        page={page}
        position={position}
        revision={revision}
        active={position === current}
        selected={selected.includes(position)}
        dragging={dragIndex === position}
        onSelect={onSelect}
        onDragStart={() => setDragIndex(position)}
        onDragEnd={() => setDragIndex(null)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (dragIndex !== null && dragIndex !== position) onMove(dragIndex, position);
          setDragIndex(null);
        }}
      />,
    );
  }
  if (win.end < pages.length - 1 && win.botH > 0) {
    children.push(<div key="rail-bottom-spacer" className="rail-spacer" style={{ height: win.botH }} />);
  }

  return (
    <div ref={scrollRef} className="rail">
      <div ref={headerRef} className="rail-header">
        <span className="rail-header-text">
          {t('rail.pages')} · {pages.length}
        </span>
        {onGridView ? (
          <button
            type="button"
            className="rail-grid-btn"
            title={t('grid.title')}
            aria-label={t('grid.title')}
            onClick={onGridView}
          >
            <IconGrid size={14} />
          </button>
        ) : null}
      </div>
      {children}
    </div>
  );
}

interface ThumbProps {
  page: PageInfo;
  position: number;
  revision: number;
  active: boolean;
  selected: boolean;
  dragging: boolean;
  onSelect: (index: number) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
}

function Thumb({
  page,
  position,
  revision,
  active,
  selected,
  dragging,
  onSelect,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: ThumbProps) {
  const t = useT();
  const { ref, inView } = useInView<HTMLButtonElement>('250px');
  const [rendered, setRendered] = useState<RenderedPage | null>(null);

  // The active thumb must stay in view: search jumps and arrow-key navigation
  // move the selection without scrolling the rail themselves.
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, revision]);

  const width = Math.round(THUMB_CSS_WIDTH * devicePixelRatioCapped());
  const size = displaySize(page, THUMB_CSS_WIDTH / Math.max(page.width, 1));

  useEffect(() => {
    if (!inView) return;

    const cached = getCached(page.index, width);
    if (cached) {
      setRendered(cached);
      return;
    }

    let alive = true;
    setRendered(null);
    getRender(page.index, width)
      .then((p) => {
        if (alive) setRendered(p);
      })
      .catch((err) => {
        /* 占位符保持原样即可，但失败必须留下日志 —— 静默吞错曾掩盖过
           渲染链路的整体故障。 */
        console.error(`render_page (thumb) failed (page ${page.index}, width ${width})`, err);
      });

    return () => {
      alive = false;
    };
  }, [inView, page.index, width, revision]);

  return (
    <button
      ref={ref}
      type="button"
      className={`thumb${active ? ' active' : ''}${selected ? ' selected' : ''}`}
      style={{ opacity: dragging ? 0.4 : 1 }}
      aria-pressed={active}
      aria-label={`${t('rail.page')} ${position + 1}`}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onClick={() => onSelect(position)}
    >
      {rendered ? (
        <img
          className="thumb-canvas"
          src={rendered.dataUrl}
          alt=""
          style={{ width: THUMB_CSS_WIDTH, height: 'auto' }}
          draggable={false}
        />
      ) : (
        <div
          className="thumb-canvas loading"
          style={{ width: THUMB_CSS_WIDTH, height: Math.min(160, Math.max(40, size.height)) }}
        />
      )}
      {selected ? <span className="thumb-badge">✓</span> : null}
      <span className="thumb-label">{position + 1}</span>
    </button>
  );
}
