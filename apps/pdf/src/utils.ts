import type { PageInfo } from './types';

/** PDF points (1/72") → CSS pixels at 100% zoom (96 dpi screen baseline). */
export const ZOOM_BASE = 96 / 72;

/** Cap device pixel ratio: 3x displays would quadruple render cost for no gain. */
export function devicePixelRatioCapped(): number {
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  return Math.min(Math.max(dpr, 1), 2);
}

/** Page dimensions in CSS pixels, accounting for intrinsic rotation. */
export function displaySize(page: PageInfo, zoom: number): { width: number; height: number } {
  const swapped = page.rotation === 90 || page.rotation === 270;
  const w = swapped ? page.height : page.width;
  const h = swapped ? page.width : page.height;
  return {
    width: Math.max(1, Math.round(w * zoom * ZOOM_BASE)),
    height: Math.max(1, Math.round(h * zoom * ZOOM_BASE)),
  };
}

/** Bitmap width to request from the backend (device pixels). */
export function renderWidth(page: PageInfo, zoom: number): number {
  return Math.round(displaySize(page, zoom).width * devicePixelRatioCapped());
}

/**
 * Bridge between the two coordinate spaces this app cannot avoid.
 *
 * Measured against the pdfium build we ship (pdfium-binaries 8057) with a
 * 200×400 page carrying `/Rotate 90`, so these are facts rather than readings
 * of the spec:
 *   - text character boxes and inserted page objects are in the **unrotated**
 *     user space (origin bottom-left) — a rect at y=100 stays at y=100;
 *   - the rendered bitmap has `/Rotate` applied: that same rect lands at
 *     display x=100, i.e. for 90° the display axes are `X = y`, `Y = x`.
 * `PageInfo.width`/`height` are the unrotated points (pdfium's own page size
 * includes `/Rotate`, so `page_infos` divides it back out), and these helpers
 * do the remaining turn so highlights, redaction boxes and stamp placement line
 * up on rotated pages. A scanned landscape contract is the common case here,
 * not an edge case.
 */

function normRotation(r: number): number {
  return ((r % 360) + 360) % 360;
}

/** Unrotated PDF rect (x, y, w, h in points) → fraction of the rotated display box. */
export function pdfRectToDisplayFrac(
  x: number, y: number, w: number, h: number,
  rotation: number, W: number, H: number,
): { left: number; top: number; width: number; height: number } {
  const an = x / W;
  const bn = (H - y - h) / H; // unrotated top-left corner
  const wn = w / W;
  const hn = h / H;
  switch (normRotation(rotation)) {
    case 90:
      // X = y, Y = x: the rect's left edge becomes its top edge.
      return { left: 1 - bn - hn, top: an, width: hn, height: wn };
    case 180:
      return { left: 1 - an - wn, top: 1 - bn - hn, width: wn, height: hn };
    case 270:
      // X = H - y, Y = W - x: both axes read from the far edge.
      return { left: bn, top: 1 - an - wn, width: hn, height: wn };
    default:
      return { left: an, top: bn, width: wn, height: hn };
  }
}

/**
 * A rect in the rotated display box (CSS pixels, top-left origin) → unrotated
 * PDF rect (points, bottom-left origin). Pass w = h = 0 to map a single point
 * (e.g. a click for note/stamp placement).
 */
export function displayRectToPdf(
  left: number, top: number, w: number, h: number,
  cssWidth: number, cssHeight: number, rotation: number, W: number, H: number,
): { x: number; y: number; width: number; height: number } {
  const L = left / cssWidth;
  const T = top / cssHeight;
  const Wd = w / cssWidth;
  const Hd = h / cssHeight;
  let an = L, bn = T, wn = Wd, hn = Hd;
  switch (normRotation(rotation)) {
    case 90:
      an = T; bn = 1 - L - Wd; wn = Hd; hn = Wd; break;
    case 180:
      an = 1 - L - Wd; bn = 1 - T - Hd; wn = Wd; hn = Hd; break;
    case 270:
      an = 1 - T - Hd; bn = L; wn = Hd; hn = Wd; break;
    default:
      break;
  }
  return { x: an * W, y: H - (bn + hn) * H, width: wn * W, height: hn * H };
}

/* ── 最近打开 ─────────────────────────────────────────────────────
   Acrobat / PDF Expert / macOS Preview 都有这一栏，它解决的是最高频的一个
   问题：「再打开上次那份」。只存路径不存内容 —— 路径本来就是用户自己的
   本地信息，刷新成本是零。
   放在 utils 而不是组件里：这是一段有分支和解析的存储逻辑，值得被独立测；
   埋在 App.tsx 里就只能靠读代码确认。 */

/** 家族命名空间前缀（rocktier.）由 family-check 的 storage-key-namespace 强制。 */
const RECENT_KEY = 'rocktier.pdf.recent';
export const RECENT_MAX = 5;

/** 读最近列表。存量值可能是任何东西（手工编辑过、别的版本写的），逐项过滤。 */
export function readRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.filter((p): p is string => typeof p === 'string').slice(0, RECENT_MAX);
  } catch {
    /* 值损坏或 storage 不可用 —— 当作没有最近记录。打开文件不该因此失败。 */
    return [];
  }
}

/** 写最近列表。storage 不可用时静默降级：本次会话内列表照常工作，只是不持久。 */
export function writeRecent(list: string[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* 同上 */
  }
}

export function clearStoredRecent(): void {
  try {
    localStorage.removeItem(RECENT_KEY);
  } catch {
    /* 同上 */
  }
}

/**
 * 字节数 → 人类可读（1024 进制）。数值 ≥100 或单位是 B 时不留小数：
 * `1023 KB` 比 `1023.0 KB` 干净，`1.5 MB` 比 `1 MB` 有用。
 */
export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(value >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

/** 一句体积对比的构成：`18.4 MB → 2.1 MB` + `-88%`。 */
export interface SizeComparison {
  /** `前 → 后`；没有基线时只报产物体积。 */
  sizes: string;
  /** 基线拿不到时为 null —— 没有输入体积就不虚构百分比。 */
  delta: string | null;
  /** 产物比输入大：语气不能是「变小了」。 */
  grew: boolean;
}

/**
 * 压缩/合并/拆分完成后的体积对比。两条硬规矩：
 * 产物字节都拿不到（`size` 统计失败为 0）就整条不报，宁可不说；
 * 变化不足 1% 时保留一位小数，否则用户会以为「白干了」。
 */
export function sizeCompare(before: number | null | undefined, after: number): SizeComparison | null {
  if (!(after > 0)) return null;
  if (!(before && before > 0)) return { sizes: formatBytes(after), delta: null, grew: false };
  const raw = ((after - before) / before) * 100;
  const rounded = Math.round(raw);
  const sign = raw < 0 ? '-' : '+';
  const delta =
    raw === 0 ? '±0%' : rounded === 0 ? `${sign}${Math.abs(raw).toFixed(1)}%` : `${sign}${Math.abs(rounded)}%`;
  return { sizes: `${formatBytes(before)} → ${formatBytes(after)}`, delta, grew: raw > 0 };
}
