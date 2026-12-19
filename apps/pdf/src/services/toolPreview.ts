// 工具面板的实时预览几何（纯函数，无 React，无 Tauri）。
//
// 为什么值得单独一层：预览一旦与 Rust 侧真实几何不一致，就比没有预览更糟 ——
// 用户按虚线框调裁剪，结果切出来的不是那个框。因此每条公式都注明它对齐哪一段
// Rust 代码，并由 tests/toolPreview.test.mjs 钉住。
//
// 坐标系沿用 utils.ts 的既有约定（也被 utils.test.mjs 钉过）：后端报的页面几何是
// **未旋转 PDF 坐标**（原点左下，`rotation excluded`），渲染位图则已按 `/Rotate` 转正。
// 所以这里一律复用 `pdfRectToDisplayFrac`，不另起一套旋转数学。
// 带 `.ts` 后缀是故意的：本模块要能被 `node --test` 直接跑（无打包器解析），
// 无后缀的说明符在原生 ESM 里会解析失败。
import { pdfRectToDisplayFrac } from '../utils.ts';
import type { CropMargins, PageInfo, SplitMode, StampKind } from '../types';

/** 分数盒 / 分数点：相对显示盒子左上角，0..1。 */
export interface FracBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 幽灵文字（水印 / 页码）在显示盒里的落点。 */
export interface StampGhost {
  /** 文字**基线起点**的分数位置。 */
  left: number;
  top: number;
  /** 字号，写成「占显示盒高的比例」，组件乘以自己的 CSS 高度即可。 */
  sizeFrac: number;
  /** CSS 角度（顺时针为正）：内容旋转叠加页面显示旋转。 */
  rotateDeg: number;
  opacity: number;
  label: string;
}

/**
 * 主画布上该画什么。工具面板改一次参数就换一份规格，`PageViewer` 只认这个判别式
 * 联合 —— 它不需要知道水印字号或裁剪留白，几何全在这里算完。
 */
export type PreviewSpec =
  | { kind: 'crop'; margins: CropMargins }
  | { kind: 'stamp'; stampKind: StampKind; text: string; fontSize: number; margin: number; opacity: number }
  | { kind: 'split'; cuts: number[] };

/** 显示方向的宽高（pt）：90/270 交换，与 `displaySize()` 同一基准。 */
function displayPt(page: PageInfo): { width: number; height: number } {
  const swapped = page.rotation === 90 || page.rotation === 270;
  return {
    width: swapped ? page.height : page.width,
    height: swapped ? page.width : page.height,
  };
}

/**
 * 裁剪预览：四边留白（显示方向 pt）→ 保留区。
 * 对齐 `pagemeta.rs::apply_crop`：判据是 `left+right >= dw || top+bottom >= dh`
 * 即报错，所以这里同样在「留白吃满」时返回 null（界面据此禁用执行、不画框）。
 */
export function cropFrac(page: PageInfo, margins: CropMargins): FracBox | null {
  const size = displayPt(page);
  const top = Math.max(0, margins.top || 0);
  const right = Math.max(0, margins.right || 0);
  const bottom = Math.max(0, margins.bottom || 0);
  const left = Math.max(0, margins.left || 0);
  const w = size.width - left - right;
  const h = size.height - top - bottom;
  if (!(w > 0 && h > 0) || !(size.width > 0 && size.height > 0)) return null;
  return {
    left: left / size.width,
    top: top / size.height,
    width: w / size.width,
    height: h / size.height,
  };
}

/* `pdf.rs::apply_stamp` 里写死的几个常数 —— 预览要跟着它们走，不能自己发挥。 */
const GLYPH_EM = 0.52; // "Helvetica averages ~0.52 em per glyph"
const SIZE_MIN = 4;
const SIZE_MAX = 200;
const OPACITY_MIN = 0.05;
const WATERMARK_DEG = 45; // 水印是斜 45° 铺满，不是横排居中
const MARGIN_MIN = 4;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

/**
 * 水印 / 页码的落点预览，逐行对齐 `apply_stamp`：
 *   - `size = font_size.clamp(4, 200)`，`alpha = (opacity.clamp(0.05, 1) * 255).round()/255`
 *   - `approx_width = label.chars().count() * size * 0.52`
 *   - 页码：`(e, f) = ((W − aw)/2, margin.clamp(4, H/3))`，不旋转 → 基线贴**底边**
 *   - 水印：矩阵含 45° 旋转，`(e, f) = (W/2 − aw·cos/2, H/2)`
 * 角度：内容由 pdfium 在未旋转页面里按 θ（逆时针）写入，位图再整页顺时针转
 * `/Rotate`，屏幕上即 `rotate = 显示旋转 − θ`。
 */
export function stampGhost(
  page: PageInfo,
  kind: StampKind,
  opts: { text: string; fontSize: number; margin: number; opacity: number; position: number; total: number },
): StampGhost | null {
  const label = kind === 'pageNumbers' ? `${opts.position + 1} / ${opts.total}` : opts.text;
  if (!label.trim()) return null;

  const size = clamp(opts.fontSize, SIZE_MIN, SIZE_MAX);
  const opacity = clamp(opts.opacity, OPACITY_MIN, 1);
  const W = page.width;
  const H = page.height;
  if (!(W > 0 && H > 0)) return null;

  // chars().count() 是标量数，UTF-16 的 .length 对 emoji 会多算 → 展开成码点。
  const aw = [...label].length * size * GLYPH_EM;
  const theta = kind === 'watermark' ? WATERMARK_DEG : 0;
  let e: number;
  let f: number;
  if (kind === 'pageNumbers') {
    e = (W - aw) / 2;
    f = clamp(opts.margin, MARGIN_MIN, H / 3);
  } else {
    const cos = Math.cos((WATERMARK_DEG * Math.PI) / 180);
    e = W / 2 - (aw * cos) / 2;
    f = H / 2;
  }

  const anchor = pdfRectToDisplayFrac(e, f, 0, 0, page.rotation, W, H);
  const shown = displayPt(page);
  return {
    left: anchor.left,
    top: anchor.top,
    sizeFrac: size / shown.height,
    rotateDeg: (page.rotation || 0) - theta,
    opacity,
    label,
  };
}

/**
 * 分割切点：返回「在此页之后切开」的 0 基页位；末页不算（它本来就结束）。
 * 区间模式走 `parseRanges`（`pdf.rs::parse_ranges` 的 TS 端口），虚线位置与真切
 * 出来的文件一致；解析失败返回 null → 界面不画预览，而不是画错的预览。
 */
export function splitCuts(pageCount: number, mode: SplitMode): number[] | null {
  if (pageCount <= 0) return [];
  if (mode.kind === 'everyPage') {
    return Array.from({ length: pageCount - 1 }, (_, i) => i);
  }
  if (mode.kind === 'everyN') {
    const size = Math.max(1, mode.n);
    const cuts: number[] = [];
    for (let i = size - 1; i < pageCount - 1; i += size) cuts.push(i);
    return cuts;
  }
  const ranges = parseRanges(mode.ranges, pageCount);
  if (!ranges) return null;
  return ranges.filter(([, end]) => end < pageCount - 1).map(([, end]) => end);
}

/**
 * `"1-3, 5, 8-"` → 0 基闭区间对。逐条对齐 `pdf.rs::parse_ranges`：逗号分段、
 * 段内 `a-b`（split_once 语义：第二个 `-` 起算非法）、缺省 a=1 / b=page_count、
 * 越界、反序、非数字、全空 → null。
 */
export function parseRanges(spec: string, pageCount: number): [number, number][] | null {
  if (pageCount <= 0) return null;
  const out: [number, number][] = [];
  for (const raw of spec.split(',')) {
    const part = raw.trim();
    if (!part) continue;
    const dash = part.indexOf('-');
    let start: number;
    let end: number;
    if (dash === -1) {
      const n = parseOne(part);
      if (n === null) return null;
      start = n;
      end = n;
    } else {
      const a = part.slice(0, dash).trim();
      const b = part.slice(dash + 1).trim();
      if (a) {
        const pa = parseOne(a);
        if (pa === null) return null;
        start = pa;
      } else start = 1;
      if (b) {
        const pb = parseOne(b);
        if (pb === null) return null;
        end = pb;
      } else end = pageCount;
    }
    if (start < 1 || end < 1 || start > pageCount || end > pageCount) return null;
    if (start > end) return null;
    out.push([start - 1, end - 1]);
  }
  return out.length > 0 ? out : null;
}

/** Rust 用 `i32::from_str`：可带符号的纯数字，超 i32 即失败。 */
function parseOne(token: string): number | null {
  if (!/^[+-]?\d+$/.test(token)) return null;
  const n = Number(token);
  if (!Number.isInteger(n) || n > 2147483647 || n < -2147483648) return null;
  return n;
}
