// 缩略图布局数学测试：左栏 thumb 高度（旋转感知 + min-height 夹取 + 无 ZOOM_BASE），
// 以及全画布网格的列数/格宽/行高与行级窗口化不变量。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  GRID_ASPECT,
  GRID_GAP,
  GRID_MAX_COLS,
  GRID_MIN_CELL_W,
  GRID_PAD_TOP,
  gridCellWidth,
  gridColumns,
  gridRowHeight,
  gridTotalHeight,
  gridWindow,
  thumbHeight,
  THUMB_CSS_WIDTH,
  THUMB_MIN_CANVAS,
} from "../src/services/thumbLayout.ts";

// A4 竖版（595x842 pt，无旋转）。
const a4Portrait = { index: 0, width: 595, height: 842, rotation: 0 };
// A4 横版（旋转 90° → 显示 842x595）。
const a4Rotated = { index: 1, width: 595, height: 842, rotation: 90 };
// 极宽横幅（5:1）。
const banner = { index: 2, width: 1000, height: 200, rotation: 0 };
// 极窄长条（1:5）。
const strip = { index: 3, width: 200, height: 1000, rotation: 0 };

test("A4 竖版：画布高 = 104*(842/595)≈147，thumb 高 = 画布 + 40", () => {
  const h = thumbHeight(a4Portrait);
  const canvasH = Math.round(104 * (842 / 595));
  assert.equal(h, canvasH + 40);
  assert.ok(canvasH > 100 && canvasH < 200); // 合理范围
});

test("旋转 90°：宽高交换，画布高 = 104*(595/842)≈74", () => {
  const h = thumbHeight(a4Rotated);
  const canvasH = Math.round(104 * (595 / 842));
  assert.equal(h, canvasH + 40);
  assert.ok(canvasH >= THUMB_MIN_CANVAS);
});

test("极宽横幅：画布高 < 40 → 夹到 min-height 40", () => {
  const h = thumbHeight(banner);
  const raw = Math.round(104 * (200 / 1000)); // ≈21
  assert.ok(raw < THUMB_MIN_CANVAS);
  assert.equal(h, THUMB_MIN_CANVAS + 40);
});

test("极窄长条：画布高 = 104*(1000/200)=520，不夹上界", () => {
  const h = thumbHeight(strip);
  const raw = Math.round(104 * (1000 / 200));
  assert.equal(h, raw + 40);
});

test("画布宽度恒为 104（比例正确，不乘 ZOOM_BASE）", () => {
  // 用 thumbHeight 反推画布高 = h - 40；对 A4 竖版应为 104*(842/595)，
  // 而非 displaySize 的 104*1.333*(842/595)（那会多 1/3）。
  const h = thumbHeight(a4Portrait);
  const canvasH = h - 40;
  assert.equal(canvasH, Math.round(104 * (842 / 595)));
  assert.ok(canvasH < Math.round(104 * (842 / 595) * 1.2)); // 确保没被 ZOOM_BASE 放大
});

/* ── 页面网格视图 ──────────────────────────────────────────────
 *
 * 网格能安全窗口化的前提全在这几条数学里：等高行 + 占位不缩水。
 * 后者一旦破了，千页文档拖滚动条时滚动条本身会跟着抖 —— 那类 bug
 * 只在真机上肉眼可见，所以必须在数学层钉死。
 */

test("列数：窄容器退化为单列，宽容器封顶，异常输入不炸", () => {
  assert.equal(gridColumns(0), 1);
  assert.equal(gridColumns(-100), 1);
  assert.equal(gridColumns(Number.NaN), 1);
  // 非有限值一律退化为单列：容器宽拿不到时，宁可竖排也不能给出 0 列。
  assert.equal(gridColumns(Infinity), 1);
  assert.equal(gridColumns(GRID_MIN_CELL_W - 1), 1);
  assert.equal(gridColumns(GRID_MIN_CELL_W * GRID_MAX_COLS * 4), GRID_MAX_COLS);
  // 每多一个最小格宽就多一列，且永远不低于「容器能塞下几列」。
  const w = 1000;
  assert.ok(gridColumns(w) <= Math.floor(w / GRID_MIN_CELL_W));
  assert.ok(gridColumns(w) >= 1);
});

test("单元格宽：平分可用宽，且不超出容器（否则横向溢出）", () => {
  for (const w of [200, 640, 1280, 2560]) {
    const cols = gridColumns(w);
    const cellW = gridCellWidth(w, cols);
    assert.ok(cellW >= 48, `${w} → cellW ${cellW} 被压瘪`);
    const used = cols * cellW + (cols - 1) * GRID_GAP;
    assert.ok(used <= w, `${w} 列 ${cols} 格 ${cellW} 溢出到 ${used}`);
  }
  // 极端窄：宁可留一个大于一半容器宽的格子也不返回 0（0 宽会让除法炸）。
  assert.ok(gridCellWidth(20, 1) > 0);
});

test("行高只跟容器宽有关，与页面比例无关（这是能行级窗口化的根）", () => {
  const cellW = gridCellWidth(1200, gridColumns(1200));
  const rowH = gridRowHeight(cellW);
  assert.equal(rowH, Math.round(cellW * GRID_ASPECT) + 22);
  assert.ok(rowH > cellW); // 页码标签要占位置
  // 同容器宽下，1 页和 1000 页的行高必须一致，否则窗口化算不出行号。
  assert.equal(gridRowHeight(cellW), rowH);
});

test("内容总高 = 首尾内边距 + 行高 + 行间距，空文档只剩内边距", () => {
  const cellW = 200;
  const cols = 4;
  assert.equal(gridTotalHeight(0, cellW, cols), GRID_PAD_TOP);
  const rowH = gridRowHeight(cellW);
  for (const count of [1, 4, 5, 100]) {
    const rows = Math.ceil(count / cols);
    assert.equal(gridTotalHeight(count, cellW, cols), GRID_PAD_TOP * 2 + rows * rowH + (rows - 1) * GRID_GAP);
  }
});

test("窗口区间：夹在 [0, rows-1]，顶部滚动时首行为 0，空文档不渲染任何行", () => {
  const cellW = 240;
  const cols = 3;
  const count = 30; // 10 行
  const top = gridWindow(0, 600, count, cols, cellW);
  assert.equal(top.startRow, 0);
  assert.ok(top.endRow >= 2);
  const bottom = gridWindow(gridTotalHeight(count, cellW, cols), 600, count, cols, cellW);
  assert.equal(bottom.endRow, Math.ceil(count / cols) - 1);
  assert.ok(bottom.startRow >= 0);
  assert.ok(bottom.startRow <= bottom.endRow, `底部窗口反转：${JSON.stringify(bottom)}`);
  const empty = gridWindow(0, 600, 0, cols, cellW);
  assert.ok(empty.endRow < empty.startRow);
  // 单行文档：上下都不该出现负占位。
  const one = gridWindow(0, 600, 1, cols, cellW);
  assert.equal(one.startRow, 0);
  assert.equal(one.endRow, 0);
  assert.equal(one.topH, GRID_PAD_TOP);
  assert.equal(one.botH, 0);
});

test("滚动到底时下方占位归零（否则末尾行永远渲染不出来）", () => {
  const cellW = 220;
  const cols = 4;
  const count = 200;
  const rows = Math.ceil(count / cols);
  const step = gridRowHeight(cellW) + GRID_GAP;
  const w = gridWindow(GRID_PAD_TOP + (rows - 1) * step, 400, count, cols, cellW);
  assert.equal(w.endRow, rows - 1);
  assert.equal(w.botH, 0);
});

test("不变量：上占位 + 渲染区间高 + 下占位 == 内容总高（滚动条不抖）", () => {
  const cellW = 180;
  const cols = 5;
  for (const count of [1, 7, 48, 501]) {
    const rows = Math.max(1, Math.ceil(count / cols));
    const step = gridRowHeight(cellW) + GRID_GAP;
    const all = gridTotalHeight(count, cellW, cols) - GRID_PAD_TOP;
    for (const scrollTop of [0, 1, 37, step - 1, step, step * 3 + 12, rows * step * 2]) {
      const w = gridWindow(scrollTop, 700, count, cols, cellW);
      if (w.endRow < w.startRow) continue; // 空文档
      const usedH = (w.endRow - w.startRow + 1) * step - GRID_GAP;
      assert.equal(w.topH + usedH + w.botH, all, `count=${count} scrollTop=${scrollTop} 占位缩水`);
    }
  }
});

test("不变量：窗口一定盖住视口（不会露出未渲染的行）", () => {
  const cellW = 190;
  const cols = 4;
  const step = gridRowHeight(cellW) + GRID_GAP;
  const count = 120;
  const rows = Math.ceil(count / cols);
  for (let i = 0; i < rows * step; i += 41) {
    const viewH = 620;
    const w = gridWindow(i, viewH, count, cols, cellW);
    const firstVisible = Math.floor(Math.max(i - GRID_PAD_TOP, 0) / step);
    const lastVisible = Math.floor(Math.max(i - GRID_PAD_TOP + viewH - 1, 0) / step);
    assert.ok(w.startRow <= firstVisible, `scrollTop=${i} 漏了上方第 ${firstVisible} 行`);
    assert.ok(w.endRow >= Math.min(lastVisible, rows - 1), `scrollTop=${i} 漏了下方第 ${lastVisible} 行`);
  }
});
