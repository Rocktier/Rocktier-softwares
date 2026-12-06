// 视口窗口化纯逻辑（无 import，Node 22.18+ 可直接 `node --test`）。
//
// `.viewer-inner` 是 flex column + `gap:G`；窗口外页面用固定高度 spacer 占位。
// 关键不变量：虚拟化后的内容总高 === 全量布局总高（每页高 + 页间 gap），
// 保证滚动条长度/位置与不虚拟化时一致。

export interface ViewportItem {
  /** 页面顶边在「仅内容、不含间隙」坐标系中的累计偏移。 */
  off: number;
  /** 页面显示高度（旋转感知，与渲染后一致）。 */
  h: number;
}

export interface ViewportLayout {
  items: ViewportItem[];
  /** 全部页面的高度之和（不含间隙）。 */
  total: number;
}

export interface PageWindow {
  /** 窗口化后实际挂载的首页（全局索引，含 margin）。 */
  start: number;
  /** 窗口化后实际挂载的末页（全局索引，含 margin）。 */
  end: number;
  /** 首窗口页上方占位块高度（吸收窗口外页高 + 其间隙）。 */
  topH: number;
  /** 末窗口页下方占位块高度。 */
  botH: number;
}

/** 在单调递增的 layout 上二分：首个 off+h > top 的页（首个可见页）。 */
export function firstVisiblePage(layout: ViewportItem[], top: number): number {
  let lo = 0;
  let hi = layout.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (layout[mid].off + layout[mid].h <= top) {
      ans = mid + 1;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.min(ans, layout.length - 1);
}

/** 二分：最后一个 off < bottom 的页（最后一个可见页）；无则 -1。 */
export function lastVisiblePage(layout: ViewportItem[], bottom: number): number {
  let lo = 0;
  let hi = layout.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (layout[mid].off < bottom) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

export interface WindowOptions {
  /** 可见页两侧各多挂几页作缓冲。 */
  margin: number;
  /** flex gap（px）。 */
  gap: number;
  /** `.viewer` 的 padding-top（px），滚动偏移换算需扣除。 */
  padTop: number;
}

/**
 * 计算窗口化挂载区间与上下占位高度。
 * `viewH` 为 0（首次渲染/尚未测量）时以 `fallbackViewH` 兜底。
 */
export function computePageWindow(
  layout: ViewportLayout,
  scrollTop: number,
  viewH: number,
  opts: WindowOptions,
  fallbackViewH = 600,
): PageWindow {
  const n = layout.items.length;
  if (n === 0) return { start: 0, end: -1, topH: 0, botH: 0 };

  const top = scrollTop - opts.padTop;
  const bottom = top + (viewH || fallbackViewH);
  const s = firstVisiblePage(layout.items, top);
  const e0 = lastVisiblePage(layout.items, bottom);
  const end = e0 < 0 ? s : e0;
  const start = Math.max(0, s - opts.margin);
  const endC = Math.min(n - 1, end + opts.margin);

  let topH = 0;
  if (start > 0) {
    // off[start-1] + h[start-1] === off[start]（连续页高累计）。
    const before = layout.items[start - 1].off + layout.items[start - 1].h;
    topH = before + (start - 1) * opts.gap;
  }

  let botH = 0;
  if (endC < n - 1) {
    const endItem = layout.items[endC];
    const afterSum = layout.total - (endItem.off + endItem.h);
    botH = afterSum + (n - 1 - endC - 1) * opts.gap;
  }

  return { start, end: endC, topH, botH };
}
