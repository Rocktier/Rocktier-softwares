import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';
import { useT } from '../i18n';
import { getCached, getRender } from '../services/renderCache';
import type { AnnotTool, MarkupRect, PageInfo, RedactRect, RenderedPage, SearchHit } from '../types';
import { devicePixelRatioCapped, displayRectToPdf, displaySize, pdfRectToDisplayFrac, renderWidth } from '../utils';
import { useInView } from '../hooks/useInView';
import { cropFrac, stampGhost } from '../services/toolPreview';
import type { PreviewSpec } from '../services/toolPreview';
import { computePageWindow } from '../services/viewportWindow';
import { pageRowIndex, rowCount, rowPagePositions, type PageViewMode } from '../services/spreadLayout';

// ── 视口窗口化（百页文档不整挂）─────────────────────────────
// `.viewer-inner` 是 flex column + gap:24px；`.viewer` padding-top:24px。
// 窗口外页面用固定高度 spacer 占位，spacer 高度取 displaySize（旋转感知，
// 与渲染后页面高度一致），gap 由 spacer 高度公式吸收（见 buildChildren）。
const GAP = 24;
const PAD_TOP = 24;
const MARGIN = 2; // 可见页 ±2 页

interface PageViewerProps {
  pages: PageInfo[];
  revision: number;
  zoom: number;
  /** Two-up spread reading mode; false keeps the single-page default. */
  spread: boolean;
  selected: number[];
  jump: { index: number; token: number } | null;
  hits: SearchHit[];
  activeHit: number;
  markupTool: AnnotTool | null;
  onMarkup: (rect: MarkupRect) => void;
  /** Redact mode armed: drags accumulate redaction rectangles instead of markup. */
  redactMode: boolean;
  /** Rectangles marked for redaction so far, shown as dashed overlays. */
  redactRects: RedactRect[];
  onRedactRect: (rect: RedactRect) => void;
  onNoteAt: (page: number, x: number, y: number) => void;
  onSelect: (index: number) => void;
  onVisible: (index: number) => void;
  onStep?: (delta: number) => void;
  /** 工具面板的实时预览（水印落点 / 裁剪框 / 分割线）；不传 = 不画。 */
  preview?: PreviewSpec | null;
}

export function PageViewer({
  pages,
  revision,
  zoom,
  spread,
  selected,
  jump,
  hits,
  activeHit,
  markupTool,
  onMarkup,
  redactMode,
  redactRects,
  onRedactRect,
  onNoteAt,
  onSelect,
  onVisible,
  onStep,
  preview,
}: PageViewerProps) {
  const t = useT();
  const viewerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(0);
  const [viewW, setViewW] = useState(0);

  const mode: PageViewMode = spread ? 'spread' : 'single';

  /* 双页并排时按「双页宽度」自动收敛到可用视口（以 100% 为基准计算一次比例，
     之后缩放仍按比例生效）：保证两页始终真的并排可见，窄窗也不会横向撑破。
     单页模式比例恒为 1，行为与之前完全一致。 */
  const spreadFactor = useMemo(() => {
    if (!spread || pages.length === 0 || viewW <= 0) return 1;
    const maxWidthAt1 = pages.reduce((m, p) => Math.max(m, displaySize(p, 1).width), 0);
    const available = Math.max(160, viewW - PAD_TOP * 2 - GAP);
    if (maxWidthAt1 <= 0) return 1;
    return Math.min(1, available / (maxWidthAt1 * 2));
  }, [pages, spread, viewW]);
  const effectiveZoom = zoom * spreadFactor;

  // 每行（单页模式 = 每页；双页模式 = 每对页）显示高度 + 累计偏移。
  const layout = useMemo(() => {
    const items: { off: number; h: number; positions: number[] }[] = [];
    let acc = 0;
    const count = rowCount(pages.length, mode);
    for (let row = 0; row < count; row += 1) {
      const positions = rowPagePositions(row, pages.length, mode);
      let h = 0;
      for (const pos of positions) {
        h = Math.max(h, displaySize(pages[pos], effectiveZoom).height);
      }
      items.push({ off: acc, h, positions });
      acc += h;
    }
    return { items, total: acc };
  }, [pages, effectiveZoom, mode]);

  // 跟踪 .viewer 的滚动与视口高度（ResizeObserver 覆盖窗口尺寸变化）。
  // 滚动事件按帧合并：150% 下每个 scroll 事件都 setState，会让整个 PageViewer
  // 每帧重渲染、窗口反复重算，页组件跟着反复挂载 → 渲染请求排成队，回看是
  // 「灰底占位 6 s 才出图」（stage332 P3）。合并到一帧一次即可。
  // 顺手给 <html> 打 scrolling 标记，让浮动工具条在滚动时退场（页文字不再从
  // 胶囊底下穿过）。用 dataset 不用 state 也是同一个理由：这里不能再多一次渲染。
  useEffect(() => {
    const el = viewerRef.current;
    if (!el) return;
    let raf = 0;
    let settle = 0;
    const read = () => {
      raf = 0;
      setScrollTop(el.scrollTop);
      setViewH(el.clientHeight);
      setViewW(el.clientWidth);
    };
    const scheduleRead = () => {
      if (!raf) raf = requestAnimationFrame(read);
    };
    const onScroll = () => {
      const root = document.documentElement;
      root.dataset.scrolling = '1';
      window.clearTimeout(settle);
      settle = window.setTimeout(() => {
        delete root.dataset.scrolling;
      }, 240);
      scheduleRead();
    };
    read();
    el.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(scheduleRead);
    ro.observe(el);
    return () => {
      window.clearTimeout(settle);
      if (raf) cancelAnimationFrame(raf);
      delete document.documentElement.dataset.scrolling;
      el.removeEventListener('scroll', onScroll);
      ro.disconnect();
    };
  }, []);

  // 可见页区间（±MARGIN 缓冲）。viewH=0 时用 600px 兜底（首次渲染）。
  const win = useMemo(
    () =>
      computePageWindow(
        layout,
        scrollTop,
        viewH,
        { margin: MARGIN, gap: GAP, padTop: PAD_TOP },
        600,
      ),
    [layout, scrollTop, viewH],
  );
  const winStart = win.start;
  const winEnd = win.end;

  // 跳页：目标页在窗口外时先滚动到其偏移，滚动事件会驱动窗口重算，
  // 目标页随之挂载，其自身 useEffect 再做 scrollIntoView 精调。
  // 仅随 jump?.token 触发（zoom 变化不重跳，保持原行为）。
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  useEffect(() => {
    if (!jump) return;
    const el = viewerRef.current;
    const row = pageRowIndex(jump.index, pages.length, spread ? 'spread' : 'single');
    const item = layoutRef.current.items[row];
    if (!el || !item) return;
    // 理想位置：所在行（单页 / 双页对）顶边对齐视口顶（含 padding + 上方行间隙）。
    // 虚拟化后内容总高不变，spacer 保证行 content-y 与全量布局一致，
    // 因此直接设 scrollTop 即把目标页带到视口顶（scrollIntoView 精调兜底）。
    el.scrollTop = item.off + row * GAP + PAD_TOP;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump?.token]);

  // Page Up/Down stay themselves; plain arrows step one page at a time. Without
  // this a long document can only be navigated with the wheel or the rail —
  // the reader region was invisible to both tab and keyboard.
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      onStep?.(1);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      onStep?.(-1);
    }
  };

  // 组装窗口化 children：窗口外为固定高度 spacer（gap 由 spacer 高度吸收）。
  const children = [];
  if (winStart > 0 && win.topH > 0) {
    children.push(<div key="top-spacer" className="viewer-spacer" style={{ height: win.topH }} />);
  }
  for (let row = winStart; row <= winEnd; row += 1) {
    const item = layout.items[row];
    if (!item) continue;
    const nodes = item.positions.map((position) => {
      const page = pages[position];
      return (
        <Page
          key={`${revision}:${page.index}`}
          page={page}
          position={position}
          revision={revision}
          zoom={effectiveZoom}
          selected={selected.includes(position)}
          jump={jump}
          hits={hits}
          activeHit={activeHit}
          markupTool={markupTool}
          onMarkup={onMarkup}
          redactMode={redactMode}
          redactRects={redactRects}
          onRedactRect={onRedactRect}
          onNoteAt={onNoteAt}
          onSelect={onSelect}
          onVisible={onVisible}
          preview={preview ?? null}
          pageCount={pages.length}
        />
      );
    });
    if (spread) {
      children.push(
        <div key={`spread:${row}:${revision}`} className="spread-row" data-row={row}>
          {nodes}
        </div>,
      );
    } else {
      children.push(nodes[0]);
    }
  }
  if (winEnd < layout.items.length - 1 && win.botH > 0) {
    children.push(<div key="bottom-spacer" className="viewer-spacer" style={{ height: win.botH }} />);
  }

  return (
    <div
      ref={viewerRef}
      className="viewer"
      tabIndex={0}
      role="region"
      aria-label={t('viewer.label')}
      onKeyDown={onKeyDown}
    >
      <div className="viewer-inner">
        {children}
      </div>
    </div>
  );
}

interface PageProps {
  page: PageInfo;
  position: number;
  revision: number;
  zoom: number;
  selected: boolean;
  jump: { index: number; token: number } | null;
  hits: SearchHit[];
  activeHit: number;
  markupTool: AnnotTool | null;
  onMarkup: (rect: MarkupRect) => void;
  redactMode: boolean;
  redactRects: RedactRect[];
  onRedactRect: (rect: RedactRect) => void;
  onNoteAt: (page: number, x: number, y: number) => void;
  onSelect: (index: number) => void;
  onVisible: (index: number) => void;
  /** 工具面板的实时预览；`null` = 不在工具模式里。 */
  preview: PreviewSpec | null;
  /** 文档总页数：页码幽灵要写「3 / 10」。 */
  pageCount: number;
}

function Page({
  page,
  position,
  revision,
  zoom,
  selected,
  jump,
  hits,
  activeHit,
  markupTool,
  onMarkup,
  redactMode,
  redactRects,
  onRedactRect,
  onNoteAt,
  onSelect,
  onVisible,
  preview,
  pageCount,
}: PageProps) {
  const { ref, inView } = useInView<HTMLDivElement>('600px');
  const [rendered, setRendered] = useState<RenderedPage | null>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const layerRef = useRef<HTMLDivElement>(null);

  const width = renderWidth(page, zoom);

  useEffect(() => {
    if (!inView) return;

    const cached = getCached(page.index, width);
    if (cached) {
      setRendered(cached);
      return;
    }

    let alive = true;
    let timer = 0;
    const start = () => {
      getRender(page.index, width)
        .then((p) => {
          if (alive) setRendered(p);
        })
        .catch((err) => {
          /* 失败留在占位符上，但绝不允许无声 —— 静默吞掉曾让一次 IPC 循环
             故障在整版里伪装成"PDF 打不开"。至少留一条可诊断的线索。 */
          console.error(`render_page failed (page ${page.index}, width ${width})`, err);
        });
    };

    /* 滚动途中刚进缓冲区的页先压 200 ms：快速滑动时这些页多半根本不会停住，
       提前发请求只会把队列塞满、让真正停下来的那一页排在十几张后面
       （stage332 P3「灰底占位 6 s」）。压延迟后滚走即被 cleanup 取消。 */
    if (document.documentElement.dataset.scrolling === '1') {
      timer = window.setTimeout(start, 200);
    } else {
      start();
    }

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [inView, page.index, width, revision]);

  // Report the page closest to the top of the viewport as "current".
  useEffect(() => {
    if (inView) onVisible(position);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView]);

  // Explicit jump from a thumbnail click or a search hit.
  useEffect(() => {
    if (jump && jump.index === position) {
      ref.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump?.token]);

  // The box must follow the same rotation-aware layout the placeholder and the
  // virtualization offsets use, otherwise a `/Rotate 90` page jumps size the
  // moment its bitmap arrives.
  const box = displaySize(page, zoom);
  const cssWidth = rendered
    ? Math.round(rendered.width / devicePixelRatioCapped())
    : box.width;
  const cssHeight = rendered
    ? Math.round(rendered.height / devicePixelRatioCapped())
    : box.height;

  // Search hits that belong to this page, keeping their document-wide index so
  // the "active" one can be emphasised across pages.
  const pageHits = hits
    .map((hit, index) => ({ ...hit, index }))
    .filter((hit) => hit.page === position);

  // Redaction rectangles drawn on this page so far, carrying their global
  // index so the append-only list gets stable React keys.
  const pageRedactRects = redactRects
    .map((rect, index) => ({ rect, index }))
    .filter(({ rect }) => rect.page === position);

  // 预览几何全部出自 `toolPreview` 的纯函数 —— 它们逐行对齐 Rust 的
  // `apply_stamp` / `apply_crop` / `parse_ranges`，所以「看到的框」就是「切出来的
  // 框」。组件这里只负责把分数摆到显示盒上，不再算一次旋转。
  const crop = preview?.kind === 'crop' ? cropFrac(page, preview.margins) : null;
  const ghost =
    preview?.kind === 'stamp'
      ? stampGhost(page, preview.stampKind, {
          text: preview.text,
          fontSize: preview.fontSize,
          margin: preview.margin,
          opacity: preview.opacity,
          position,
          total: pageCount,
        })
      : null;
  // 分割线画在本页下沿：`cuts` 是「在这页之后切开」的 0 基页位。
  const cutHere = preview?.kind === 'split' && preview.cuts.includes(position);

  const localPoint = (e: ReactMouseEvent) => {
    const el = layerRef.current;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const endDrag = () => {
    if (!drag) return;
    const left = Math.min(drag.x0, drag.x1);
    const top = Math.min(drag.y0, drag.y1);
    const w = Math.abs(drag.x1 - drag.x0);
    const h = Math.abs(drag.y1 - drag.y0);
    setDrag(null);

    if (markupTool === 'note' || markupTool === 'sign' || markupTool === 'dsign') {
      // Notes and signatures are placed with a click, not a drag.
      if (w > 6 || h > 6) return;
      // Map the click from the rotated display box back to unrotated PDF coords.
      // `p.x / p.y` 是未旋转的 PDF 点（左下原点），与后端 add_signature / sign_pdf
      // 用的是同一套映射，所以旋转页不需要再换算 —— 数字签名放置模式复用这一支。
      const p = displayRectToPdf(left, top, 0, 0, cssWidth, cssHeight, page.rotation, page.width, page.height);
      onNoteAt(position, p.x, p.y);
      return;
    }

    if (w < 4 || h < 4) return;
    // Map the dragged rect from the rotated display box back to unrotated PDF coords.
    const r = displayRectToPdf(left, top, w, h, cssWidth, cssHeight, page.rotation, page.width, page.height);
    if (redactMode) {
      // Redaction accumulates rectangles; they apply together on confirm.
      onRedactRect({
        page: position,
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
      });
      return;
    }
    onMarkup({
      page: position,
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
    });
  };

  return (
    <div
      ref={ref}
      className={`page${selected ? ' selected' : ''}`}
      style={{ width: cssWidth, height: cssHeight }}
      onClick={() => onSelect(position)}
    >
      {rendered ? (
        <img
          className="page-canvas"
          src={rendered.dataUrl}
          alt=""
          style={{ width: cssWidth, height: cssHeight }}
          draggable={false}
        />
      ) : (
        <div className="page-placeholder" style={{ width: cssWidth, height: cssHeight }}>
          {position + 1}
        </div>
      )}

      {pageHits.map((hit) => {
        // Search hits are in unrotated PDF coords; rotate them into the
        // displayed (already-rotated) bitmap's box so the highlight lines up.
        const f = pdfRectToDisplayFrac(
          hit.x, hit.y, hit.width, hit.height, page.rotation, page.width, page.height,
        );
        return (
          <span
            key={hit.index}
            className={`hit${hit.index === activeHit ? ' active' : ''}`}
            style={{
              left: `${f.left * 100}%`,
              top: `${f.top * 100}%`,
              width: `${f.width * 100}%`,
              height: `${f.height * 100}%`,
            }}
          />
        );
      })}

      {/* Rectangles marked for redaction, in PDF coords like search hits. */}
      {pageRedactRects.map(({ rect, index }) => {
        const f = pdfRectToDisplayFrac(
          rect.x, rect.y, rect.width, rect.height, page.rotation, page.width, page.height,
        );
        return (
          <span
            key={`redact:${index}`}
            className="redact-box"
            style={{
              left: `${f.left * 100}%`,
              top: `${f.top * 100}%`,
              width: `${f.width * 100}%`,
              height: `${f.height * 100}%`,
            }}
          />
        );
      })}

      {/* 工具面板的实时预览：裁剪留白框 / 水印与页码幽灵 / 分割线。
          一律 pointer-events:none —— 预览不能挡住选字与框选。 */}
      {crop ? (
        <span
          className="pv-crop"
          style={{
            left: `${crop.left * 100}%`,
            top: `${crop.top * 100}%`,
            width: `${crop.width * 100}%`,
            height: `${crop.height * 100}%`,
          }}
        />
      ) : null}

      {ghost ? (
        <span
          className="pv-stamp"
          style={{
            left: `${ghost.left * 100}%`,
            top: `${ghost.top * 100}%`,
            fontSize: Math.max(6, Math.round(ghost.sizeFrac * cssHeight)),
            opacity: ghost.opacity,
            transform: `rotate(${ghost.rotateDeg}deg) translateY(-0.72em)`,
            transformOrigin: '0 0',
          }}
        >
          {ghost.label}
        </span>
      ) : null}

      {cutHere ? <span className="pv-cut" aria-hidden="true" /> : null}

      {markupTool || redactMode ? (
        <div
          ref={layerRef}
          className="annot-layer"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => {
            const p = localPoint(e);
            setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
          }}
          onMouseMove={(e) => {
            if (!drag) return;
            const p = localPoint(e);
            setDrag({ ...drag, x1: p.x, y1: p.y });
          }}
          onMouseUp={endDrag}
          onMouseLeave={() => setDrag(null)}
        >
          {drag ? (
            <div
              className={`annot-preview ${redactMode ? 'redact' : markupTool}`}
              style={{
                left: Math.min(drag.x0, drag.x1),
                top: Math.min(drag.y0, drag.y1),
                width: Math.abs(drag.x1 - drag.x0),
                height: Math.abs(drag.y1 - drag.y0),
              }}
            />
          ) : null}
        </div>
      ) : null}

      <span className="page-index">{position + 1}</span>
    </div>
  );
}
