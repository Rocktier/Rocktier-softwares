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

/* ------------------------------------------------------------------ B2
 * 面积单位换算与比例校准。
 *
 * 图纸世界坐标没有物理单位：校准前 1 个世界单位就是 1 个图纸单位。
 * 校准记录「一段已知边的图上长度 rawLength → 用户填写的真实长度
 * realLength（单位 unit）」得到的 factor = realLength / rawLength。
 * 之后距离乘 factor、面积乘 factor²，面积再按 mm² / m² / ft² 换算。
 * 纯函数，不碰 Svelte / DOM，Node 测试可直接 import。
 */

export type LengthUnit = "mm" | "cm" | "m" | "in" | "ft";
export type AreaUnit = "mm2" | "m2" | "ft2";

export interface Calibration {
  /** 用户填写的真实长度（unit 为单位）。 */
  realLength: number;
  /** 在图上量到的已知边原始长度（世界单位）。 */
  rawLength: number;
  /** 1 世界单位 = factor × unit；距离乘 factor、面积乘 factor²。 */
  factor: number;
  unit: LengthUnit;
}

const METERS_PER_UNIT: Record<LengthUnit, number> = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
  in: 0.0254,
  ft: 0.3048,
};

const AREA_UNIT_M2: Record<AreaUnit, number> = {
  mm2: 1e-6,
  m2: 1,
  ft2: 0.09290304,
};

export const LENGTH_UNITS: readonly LengthUnit[] = ["mm", "cm", "m", "in", "ft"];
export const AREA_UNITS: readonly AreaUnit[] = ["mm2", "m2", "ft2"];
export const AREA_UNIT_LABELS: Record<AreaUnit, string> = {
  mm2: "mm²",
  m2: "m²",
  ft2: "ft²",
};

function isLengthUnit(v: unknown): v is LengthUnit {
  return typeof v === "string" && v in METERS_PER_UNIT;
}

export function isAreaUnit(v: unknown): v is AreaUnit {
  return typeof v === "string" && v in AREA_UNIT_M2;
}

/** 长度换算：from → to，单位均按米制基准。 */
export function convertLength(value: number, from: LengthUnit, to: LengthUnit): number {
  if (!Number.isFinite(value)) return 0;
  if (!isLengthUnit(from) || !isLengthUnit(to)) return value;
  return (value * METERS_PER_UNIT[from]) / METERS_PER_UNIT[to];
}

/** 面积换算：入参 from 是长度单位，表示 from²（如 mm² → m² / ft²）。 */
export function convertArea(value: number, from: LengthUnit, to: AreaUnit): number {
  if (!Number.isFinite(value)) return 0;
  if (!isLengthUnit(from) || !isAreaUnit(to)) return value;
  const fromM2 = METERS_PER_UNIT[from] * METERS_PER_UNIT[from];
  return (value * fromM2) / AREA_UNIT_M2[to];
}

/** 由 $INSUNITS 得到图纸的基础长度单位；未声明（0/未知）时面积换算按 mm 计。 */
export function baseLengthUnit(insunits: number | undefined): LengthUnit {
  switch (insunits) {
    case 1:
      return "in";
    case 2:
      return "ft";
    case 4:
      return "mm";
    case 5:
      return "cm";
    case 6:
      return "m";
    default:
      return "mm";
  }
}

/** 用一段已知边建立校准；任一端非正数 / 非有限值都返回 null（永不静默写入坏比例）。 */
export function makeCalibration(rawLength: number, realLength: number, unit: LengthUnit = "mm"): Calibration | null {
  if (!Number.isFinite(rawLength) || !Number.isFinite(realLength)) return null;
  if (rawLength <= 0 || realLength <= 0) return null;
  if (!isLengthUnit(unit)) return null;
  return { realLength, rawLength, factor: realLength / rawLength, unit };
}

/** localStorage 反序列化校验：坏数据不进入测量显示。 */
export function isCalibration(v: unknown): v is Calibration {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  return (
    typeof c.realLength === "number" &&
    Number.isFinite(c.realLength) &&
    c.realLength > 0 &&
    typeof c.rawLength === "number" &&
    Number.isFinite(c.rawLength) &&
    c.rawLength > 0 &&
    typeof c.factor === "number" &&
    Number.isFinite(c.factor) &&
    c.factor > 0 &&
    isLengthUnit(c.unit)
  );
}

/** 把原始世界距离换成校准后的数值；未校准返回原值 + unit=null。 */
export function calibratedLength(raw: number, cal: Calibration | null): { value: number; unit: LengthUnit | null } {
  if (!cal) return { value: raw, unit: null };
  return { value: raw * cal.factor, unit: cal.unit };
}

/** 面积读数：原始世界面积 → 校准 → 目标面积单位（mm² / m² / ft²）。 */
export function areaDisplay(
  rawArea: number,
  target: AreaUnit,
  cal: Calibration | null,
  insunits: number | undefined,
): { value: number; label: string } {
  const from = cal ? cal.unit : baseLengthUnit(insunits);
  const calibrated = cal ? rawArea * cal.factor * cal.factor : rawArea;
  return { value: convertArea(calibrated, from, target), label: AREA_UNIT_LABELS[target] };
}
