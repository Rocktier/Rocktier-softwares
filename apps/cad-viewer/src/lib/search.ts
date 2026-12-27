/**
 * B2 图纸文字查找：把 scene.meta.texts 建成可搜索索引（文本 + 包围盒），
 * 支持子串与模糊（字符按序出现）匹配，返回分数排序的结果。
 *
 * 纯函数，只 import type，不碰 Svelte / DOM；Node 测试可直接 import。
 */

import type { TextItem } from "./scene";

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Visibility {
  has(layer: number): boolean;
}

export interface IndexedText {
  id: number;
  text: string;
  norm: string;
  layer: number;
  bbox: BBox;
}

export interface TextIndex {
  entries: IndexedText[];
}

export interface TextMatch {
  id: number;
  text: string;
  layer: number;
  bbox: BBox;
  score: number;
  kind: "substring" | "fuzzy";
  /** 命中区间（原文下标，[start, end)），供结果列表高亮。 */
  ranges: Array<[number, number]>;
}

/** 粗略字宽比例（相对字高）：用于搜索定位与高亮框，不求像素级精确。 */
const CHAR_WIDTH_RATIO = 0.6;
const LINE_HEIGHT_RATIO = 1.66;

/**
 * 估算一条 TEXT/MTEXT 的世界坐标 AABB。
 *
 * 与 text.ts 的渲染约定对齐：宽度按最长行 × 字高 × 0.6 × 宽度因子，
 * 对齐方式（ha/va）决定锚点在哪一侧，最后绕锚点按 rot（逆时针、度）旋转。
 */
export function textBBox(item: TextItem): BBox {
  const h = Number.isFinite(item.h) && item.h > 0 ? item.h : 1;
  const wf = item.wf && Number.isFinite(item.wf) && item.wf > 0 ? item.wf : 1;
  const lines = item.text.split("\n");
  const n = lines.length || 1;
  let longest = 1;
  for (const line of lines) {
    const len = [...line].length;
    if (len > longest) longest = len;
  }
  const width = longest * h * CHAR_WIDTH_RATIO * wf;
  const lineH = h * LINE_HEIGHT_RATIO;
  const blockH = n === 1 ? h * 1.2 : (n - 1) * lineH + h * 1.2;

  let left: number;
  if (item.ha === 1) left = -width / 2;
  else if (item.ha === 2) left = -width;
  else left = 0;
  const right = left + width;

  let bottom: number;
  let top: number;
  if (item.va === 1) {
    bottom = 0;
    top = blockH;
  } else if (item.va === 2) {
    bottom = -blockH / 2;
    top = blockH / 2;
  } else if (item.va === 3) {
    bottom = -blockH;
    top = 0;
  } else {
    // baseline：首行基线在锚点，多行向下排
    bottom = -(n - 1) * lineH - h * 0.3;
    top = h * 0.95;
  }

  const rot = Number.isFinite(item.rot) ? item.rot : 0;
  const rad = (rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const corners: Array<[number, number]> = [
    [left, bottom],
    [right, bottom],
    [right, top],
    [left, top],
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [lx, ly] of corners) {
    // 世界坐标 Y 向上；本地 x 沿基线、y 为字顶方向
    const x = item.x + lx * cos - ly * sin;
    const y = item.y + lx * sin + ly * cos;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/** 只收当前布局、未隐藏图层、非空白的文字。 */
export function buildTextIndex(
  texts: readonly TextItem[],
  layout: number,
  hidden?: Visibility | null,
): TextIndex {
  const entries: IndexedText[] = [];
  for (let i = 0; i < texts.length; i++) {
    const item = texts[i];
    if (item.layout !== layout) continue;
    if (hidden?.has(item.layer)) continue;
    if (!item.text || !item.text.trim()) continue;
    entries.push({
      id: i,
      text: item.text,
      norm: item.text.toLowerCase(),
      layer: item.layer,
      bbox: textBBox(item),
    });
  }
  return { entries };
}

interface TermMatch {
  ranges: Array<[number, number]>;
  score: number;
  kind: "substring" | "fuzzy";
}

function isBoundary(hay: string, at: number): boolean {
  if (at <= 0) return true;
  return !/[a-z0-9_]/.test(hay[at - 1]);
}

function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  if (ranges.length < 2) return ranges;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Array<[number, number]> = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const last = out[out.length - 1];
    const cur = sorted[i];
    if (cur[0] <= last[1]) last[1] = Math.max(last[1], cur[1]);
    else out.push(cur);
  }
  return out;
}

function substringTerm(hay: string, term: string): TermMatch | null {
  const at = hay.indexOf(term);
  if (at < 0) return null;
  let score = 1000 - Math.min(at, 200);
  if (at === 0) score += 40;
  else if (isBoundary(hay, at)) score += 20;
  if (hay.length === term.length) score += 400;
  return { ranges: [[at, at + term.length]], score, kind: "substring" };
}

function fuzzyTerm(hay: string, term: string): TermMatch | null {
  if (term.length < 2 || hay.length < term.length) return null;
  let pos = 0;
  let first = -1;
  let last = -1;
  const ranges: Array<[number, number]> = [];
  for (let i = 0; i < hay.length && pos < term.length; i++) {
    if (hay[i] !== term[pos]) continue;
    if (first < 0) first = i;
    last = i;
    const prev = ranges[ranges.length - 1];
    if (prev && prev[1] === i) prev[1] = i + 1;
    else ranges.push([i, i + 1]);
    pos++;
  }
  if (pos < term.length) return null;
  const span = last - first + 1;
  const gaps = span - term.length;
  const density = term.length / span;
  const score =
    420 + density * 80 - Math.min(gaps * 3, 120) - Math.min(first, 50) * 0.5;
  return { ranges, score, kind: "fuzzy" };
}

function matchTerm(hay: string, term: string): TermMatch | null {
  return substringTerm(hay, term) ?? fuzzyTerm(hay, term);
}

function matchEntry(entry: IndexedText, query: string): Omit<TextMatch, "id" | "text" | "layer" | "bbox"> | null {
  const hay = entry.norm;
  // 整句子串优先：用户输入带空格的完整标注时，位置/边界加分更符合直觉。
  const phrase = substringTerm(hay, query);
  if (phrase) return phrase;

  const terms = query.split(" ").filter(Boolean);
  if (!terms.length) return null;
  if (terms.length === 1) return matchTerm(hay, terms[0]);

  const ranges: Array<[number, number]> = [];
  let total = 0;
  let fuzzy = false;
  for (const term of terms) {
    const m = matchTerm(hay, term);
    if (!m) return null;
    ranges.push(...m.ranges);
    total += m.score;
    if (m.kind === "fuzzy") fuzzy = true;
  }
  return {
    ranges: mergeRanges(ranges),
    score: total / terms.length,
    kind: fuzzy ? "fuzzy" : "substring",
  };
}

/** 搜索索引：子串优先、模糊兜底；按分数降序，同分按原文顺序。 */
export function searchTextIndex(index: TextIndex, query: string, limit = 100): TextMatch[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!q) return [];
  const out: TextMatch[] = [];
  for (const entry of index.entries) {
    const m = matchEntry(entry, q);
    if (!m) continue;
    out.push({
      id: entry.id,
      text: entry.text,
      layer: entry.layer,
      bbox: entry.bbox,
      score: m.score,
      kind: m.kind,
      ranges: m.ranges,
    });
  }
  out.sort((a, b) => b.score - a.score || a.id - b.id);
  const max = Math.max(0, Math.floor(limit));
  return out.length > max ? out.slice(0, max) : out;
}
