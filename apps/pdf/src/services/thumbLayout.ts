// thumb 高度纯逻辑（无 import 除类型；Node 22.18+ 可直接 `node --test`）。
//
// `.thumb` 高度 = 8 上内边距 + 画布 + 6 内部 gap + 标签(≈16) + 10 下内边距。
// 画布是固定 104 CSS px 宽、`height:auto`（`.thumb-canvas` min-height:40px），
// 因此真实渲染画布高 = max(40, 104 × 显示高/显示宽)。
// 注意：不要用 `displaySize`（其乘了 ZOOM_BASE=96/72 的 point→CSS 换算），
// 那是给主视图 100% 缩放用的；thumb 画布固定 104px 宽，不含 ZOOM_BASE。
import type { PageInfo } from '../types';

export const THUMB_CSS_WIDTH = 104;
export const THUMB_MIN_CANVAS = 40;
const THUMB_VPAD = 8 + 10;
const THUMB_GAP = 6;
const THUMB_LABEL_H = 16;

/** 单个 thumb 的估算显示高度（旋转感知，与渲染后画布高度一致）。 */
export function thumbHeight(page: PageInfo): number {
  const swapped = page.rotation === 90 || page.rotation === 270;
  const dispW = swapped ? page.height : page.width;
  const dispH = swapped ? page.width : page.height;
  const canvasH = Math.max(
    THUMB_MIN_CANVAS,
    Math.round((THUMB_CSS_WIDTH * dispH) / Math.max(dispW, 1)),
  );
  return THUMB_VPAD + THUMB_GAP + THUMB_LABEL_H + canvasH;
}

/* ── 页面网格视图（全画布多列）───────────────────────────────────
 *
 * 网格与左栏缩略图的取舍相反：左栏是竖排窄列（高度随页面比例浮动，用
 * `thumbHeight` 逐条估偏移）；网格是**等高方格**，页面图在格内居中留白。
 * 等高换来的是简单的行级窗口化 —— 一行的高度只跟容器宽有关，与页面比例无关，
 * 因此千页文档也能用 `scrollTop / rowH` 直接算出该渲染哪几行。
 */

/** 单元格内容的最小可接受宽：低于它就少要一列，而不是把格子压瘪。 */
export const GRID_MIN_CELL_W = 132;
/** 再多列也没意义：格子已经小到来不及认页面内容。 */
export const GRID_MAX_COLS = 8;
/** 格子与格子之间的间距（横向纵向同一个值，和 CSS 里保持一致）。 */
export const GRID_GAP = 12;
/** 网格容器左右内边距（与 CSS 的 padding-inline 一致）。 */
export const GRID_PAD_X = 16;
/** 网格容器上内边距（工具条下方到第一行）。 */
export const GRID_PAD_TOP = 12;
/** 格子内容的高宽比：比 A4 竖版(1.414)矮一点，让横竖页都留白均匀。 */
export const GRID_ASPECT = 4 / 3;
/** 格子底部的页码标签占位。 */
export const GRID_LABEL_H = 22;

/** 容器宽 → 列数。宽度拿不到时退化为单列，绝不返回 0（0 列会让除法炸）。 */
export function gridColumns(containerW: number): number {
  if (!Number.isFinite(containerW) || containerW <= 0) return 1;
  return Math.max(1, Math.min(GRID_MAX_COLS, Math.floor(containerW / GRID_MIN_CELL_W)));
}

/** 单元格内容宽：容器宽扣掉左右内边距与列间 gap 后平分。 */
export function gridCellWidth(containerW: number, cols: number): number {
  const usable = Math.max(containerW, 0) - GRID_PAD_X * 2 - GRID_GAP * Math.max(cols - 1, 0);
  return Math.max(48, Math.floor(usable / Math.max(cols, 1)));
}

/** 一行的总高（格子内容 + 页码标签）；行与行之间另加 `GRID_GAP`。 */
export function gridRowHeight(cellW: number): number {
  return Math.round(cellW * GRID_ASPECT) + GRID_LABEL_H;
}

/** 整张网格的内容总高（含首尾内边距）。 */
export function gridTotalHeight(count: number, cellW: number, cols: number): number {
  if (count <= 0) return GRID_PAD_TOP;
  const rows = Math.ceil(count / Math.max(cols, 1));
  const rowH = gridRowHeight(cellW);
  return GRID_PAD_TOP + rows * rowH + (rows - 1) * GRID_GAP + GRID_PAD_TOP;
}

export interface GridWindow {
  /** 首个需要渲染的行（含）。 */
  startRow: number;
  /** 末个需要渲染的行（含）。 */
  endRow: number;
  /** 窗口上方用占位撑起来的高度。 */
  topH: number;
  /** 窗口下方用占位撑起来的高度。 */
  botH: number;
}

/**
 * 行级窗口化：只渲染视口内（外加上下各一行余量）的行。
 *
 * 不变量（测试守这条）：`topH + 渲染区间高 + botH` 恒等于「不含首尾内边距的
 * 内容高」，占位不缩水，滚动条比例才不会随窗口滑动而跳动。
 */
export function gridWindow(
  scrollTop: number,
  viewH: number,
  count: number,
  cols: number,
  cellW: number,
): GridWindow {
  if (count <= 0) return { startRow: 0, endRow: -1, topH: GRID_PAD_TOP, botH: 0 };
  const rows = Math.max(1, Math.ceil(Math.max(count, 0) / Math.max(cols, 1)));
  const step = gridRowHeight(cellW) + GRID_GAP;
  const bodyTop = Math.max(scrollTop - GRID_PAD_TOP, 0);
  const first = Math.floor(bodyTop / step);
  const visible = Math.max(1, Math.ceil(Math.max(viewH, 1) / step));
  const startRow = Math.max(0, first - 1);
  const endRow = Math.min(rows - 1, first + visible);
  const topH = GRID_PAD_TOP + startRow * step;
  const usedH = (endRow - startRow + 1) * step - GRID_GAP;
  const allH = rows * step - GRID_GAP;
  return { startRow, endRow, topH, botH: Math.max(allH - (startRow * step + usedH), 0) };
}
