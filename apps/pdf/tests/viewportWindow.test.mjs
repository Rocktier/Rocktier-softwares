// 视口窗口化纯逻辑测试。
//
// 直接 import .ts：Node 22.18+ 默认剥类型，该模块无任何 import，
// 不需 vite / vitest / node_modules 就能测。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  computePageWindow,
  firstVisiblePage,
  lastVisiblePage,
} from "../src/services/viewportWindow.ts";

const GAP = 24;
const PAD = 24;
const MARGIN = 2;
const OPTS = { margin: MARGIN, gap: GAP, padTop: PAD };

/** 等高层页面布局：n 页，每页高 h。 */
function flat(n, h) {
  const items = [];
  let acc = 0;
  for (let i = 0; i < n; i++) {
    items.push({ off: acc, h });
    acc += h;
  }
  return { items, total: acc };
}

/** 从任意窗口推算「虚拟化后内容总高」（用公式复核不变量）。 */
function virtualTotal(layout, w, opts) {
  const sum = layout.items
    .slice(w.start, w.end + 1)
    .reduce((a, it) => a + it.h, 0);
  const children = (w.start > 0 ? 1 : 0) + (w.end < layout.items.length - 1 ? 1 : 0) + (w.end - w.start + 1);
  const gaps = Math.max(0, children - 1);
  return w.topH + sum + w.botH + gaps * opts.gap;
}

test("firstVisiblePage：首个可见页", () => {
  // 页高 100，间隙不计。top=150 → 第 1 页（off=100）可见，返回 1。
  const l = flat(5, 100).items;
  assert.equal(firstVisiblePage(l, 0), 0);
  assert.equal(firstVisiblePage(l, 100), 1); // 恰好第 1 页顶边在视口顶
  assert.equal(firstVisiblePage(l, 150), 1);
  assert.equal(firstVisiblePage(l, 250), 2);
  assert.equal(firstVisiblePage(l, 1000), 4); // 越界 → 末页
});

test("lastVisiblePage：最后一个可见页", () => {
  const l = flat(5, 100).items;
  assert.equal(lastVisiblePage(l, 0), -1); // 视口在页 0 之前
  assert.equal(lastVisiblePage(l, 50), 0);
  assert.equal(lastVisiblePage(l, 250), 2); // 页 3 顶边=300 ≥ 250
  assert.equal(lastVisiblePage(l, 1000), 4);
});

test("空文档：窗口为空且无占位", () => {
  const w = computePageWindow({ items: [], total: 0 }, 0, 600, OPTS);
  assert.equal(w.start, 0);
  assert.equal(w.end, -1);
  assert.equal(w.topH, 0);
  assert.equal(w.botH, 0);
});

test("小文档（不足一屏）：全部挂载，无占位", () => {
  const l = flat(3, 100); // 总高 300
  const w = computePageWindow(l, 0, 600, OPTS);
  assert.equal(w.start, 0);
  assert.equal(w.end, 2);
  assert.equal(w.topH, 0);
  assert.equal(w.botH, 0);
});

test("百页文档初始滚动：窗口含前几页 + 下占位", () => {
  const l = flat(100, 300); // 每页 300，总 30000
  const w = computePageWindow(l, 0, 800, OPTS);
  // 视口 [0, 800)：页 0（0-300）、页 1（300-600）、页 2（600-900 部分）可见。
  // ±2 页缓冲 → [0, 4]。
  assert.equal(w.start, 0);
  assert.equal(w.end, 4);
  assert.equal(w.topH, 0);
  assert.ok(w.botH > 0);
  // 不变量：虚拟化总高 === 全量总高。
  assert.equal(virtualTotal(l, w, OPTS), l.total + (l.items.length - 1) * GAP);
});

test("滚动到中部：上下都有占位，且不变量成立", () => {
  const l = flat(100, 300);
  // 滚到页 40 顶边（40*300=12000）。视口 [12000, 12800)。
  const w = computePageWindow(l, 12000, 800, OPTS);
  assert.ok(w.start > 0);
  assert.ok(w.end < 99);
  assert.ok(w.topH > 0);
  assert.ok(w.botH > 0);
  // 目标页应包含在窗口内。
  assert.ok(w.start <= 40 && w.end >= 40);
  assert.equal(virtualTotal(l, w, OPTS), l.total + (l.items.length - 1) * GAP);
});

test("滚动到末尾：仅上占位，窗口含末几页", () => {
  const l = flat(100, 300);
  const bottom = l.total + (l.items.length - 1) * GAP; // 全量内容高
  const w = computePageWindow(l, bottom - 800, 800, OPTS);
  assert.equal(w.end, 99);
  assert.ok(w.start > 0);
  assert.equal(w.botH, 0);
  assert.equal(virtualTotal(l, w, OPTS), l.total + (l.items.length - 1) * GAP);
});

test("不等高页面（旋转 90/270 页）：窗口与不变量仍成立", () => {
  // 混合高度：200, 600, 200, 1000, 200（如横竖混合 PDF）。
  const hs = [200, 600, 200, 1000, 200];
  const items = [];
  let acc = 0;
  for (const h of hs) {
    items.push({ off: acc, h });
    acc += h;
  }
  const l = { items, total: acc };
  const w = computePageWindow(l, 0, 900, OPTS);
  assert.equal(w.start, 0);
  assert.ok(w.end >= 3); // 页 0..3 至少部分可见（0-200,200-800,800-1000,1000-2000）
  assert.equal(virtualTotal(l, w, OPTS), l.total + (hs.length - 1) * GAP);
});

test("viewH 为 0（未测量）：以 600 兜底，不崩溃", () => {
  const l = flat(50, 300);
  const w = computePageWindow(l, 0, 0, OPTS);
  assert.equal(w.start, 0);
  assert.ok(w.end > 0);
});

test("zoom 变化（页高变化）→ 布局重算，不变量随新布局成立", () => {
  const l = flat(60, 500); // 放大后页高 500
  const w = computePageWindow(l, 1500, 800, OPTS);
  assert.ok(w.start <= 3 && w.end >= 4);
  assert.equal(virtualTotal(l, w, OPTS), l.total + (l.items.length - 1) * GAP);
});
