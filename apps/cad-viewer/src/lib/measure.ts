/**
 * 连续测量：多段线长度 / 闭合面积 / 相邻段夹角 / 弧长。
 *
 * 纯几何，不碰 Svelte、相机或画布 —— 坐标进来、数字出去。现有单次拖拽
 * 量距离那套留在 Viewer.svelte 里不动，连续测量是并列的第二种工具，
 * 不把已经验过的交互改写一遍。
 *
 * 单位是图纸世界单位（与 snap.ts 一致）；角度一律返回度，面积取绝对值
 * （点序随鼠标方向变化，负值对用户没有意义）。
 */

export interface Pt {
  x: number;
  y: number;
}

export interface ChainSummary {
  /** 有效线段数（相邻两点重合的段不算） */
  segments: number;
  /** 逐段 Euclidean 长度之和 */
  length: number;
  /** 闭合后由鞋带公式算出的面积；不足三点时为 0 */
  area: number;
  /** 相邻段的夹角（度）列表，用于「这里拐了多少」 */
  angles: number[];
}

/** 逐段累积长度。重合点不产生长度，也不该在面积里制造退化边。 */
export function polylineLength(points: readonly Pt[]): number {
  let sum = 0;
  for (let i = 1; i < points.length; i++) {
    sum += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return sum;
}

/** 鞋带公式。闭合与否由调用方决定：传入的点序列首尾不重复时自动闭合。 */
export function polygonArea(points: readonly Pt[]): number {
  if (points.length < 3) return 0;
  let twice = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    twice += a.x * b.y - b.x * a.y;
  }
  return Math.abs(twice) / 2;
}

/** 三段两向量在顶点 cur 的夹角，返回 0–180 度。 */
export function angleAt(prev: Pt, cur: Pt, next: Pt): number {
  const ax = prev.x - cur.x;
  const ay = prev.y - cur.y;
  const bx = next.x - cur.x;
  const by = next.y - cur.y;
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (la === 0 || lb === 0) return 0;
  // 夹角用点积，叉积只用来定符号；acos 的数值域比 atan2 更容易在 0/180 处抖。
  const cos = Math.min(1, Math.max(-1, (ax * bx + ay * by) / (la * lb)));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** 弧长 = 半径 × 圆心角（弧度）。角度差取绝对值，跨 0/360 也正确。 */
export function arcLength(radius: number, startDeg: number, endDeg: number): number {
  const r = Math.abs(radius);
  if (!Number.isFinite(r) || r <= 0) return 0;
  let delta = Math.abs(endDeg - startDeg) % 360;
  if (delta > 180) delta = 360 - delta;
  return (r * delta * Math.PI) / 180;
}

/** 一次算齐连续测量的几项读数。angles[i] 是 points[i+1] 处的夹角。 */
export function chainSummary(points: readonly Pt[]): ChainSummary {
  const angles: number[] = [];
  let segments = 0;
  for (let i = 1; i + 1 < points.length; i++) {
    const a = angleAt(points[i - 1], points[i], points[i + 1]);
    if (a > 0) angles.push(a);
  }
  for (let i = 1; i < points.length; i++) {
    if (Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y) > 0) segments++;
  }
  return {
    segments,
    length: polylineLength(points),
    area: points.length >= 3 ? polygonArea(points) : 0,
    angles,
  };
}
