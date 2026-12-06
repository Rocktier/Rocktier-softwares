// thumb 高度估算测试：旋转感知 + min-height 夹取 + 无 ZOOM_BASE。
import { test } from "node:test";
import assert from "node:assert/strict";

import { thumbHeight, THUMB_CSS_WIDTH, THUMB_MIN_CANVAS } from "../src/services/thumbLayout.ts";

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
