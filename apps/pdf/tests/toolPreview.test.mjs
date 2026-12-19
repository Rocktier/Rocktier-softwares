// ② 工具面板的实时预览几何 —— 预览必须等于结果，否则比没有预览更糟。
//
// 三条判据值得钉：
//   ① 水印/页码的落点公式逐行对齐 `pdf.rs::apply_stamp`（0.52 字宽系数、45° 斜排、
//      页码贴底边、字号与透明度夹取）；
//   ② 裁剪框用显示方向尺寸（`pagemeta.rs::apply_crop` 判据 `>= dw/dh` 即报错）；
//   ③ parseRanges 与 `pdf.rs::parse_ranges` 同语义 —— 分割虚线就是真切出来的位置。
import { test } from "node:test";
import assert from "node:assert/strict";

import { cropFrac, parseRanges, splitCuts, stampGhost } from "../src/services/toolPreview.ts";

const portrait = { index: 0, width: 595, height: 842, rotation: 0 };
const rotated = { index: 1, width: 595, height: 842, rotation: 90 };
const flipped = { index: 2, width: 595, height: 842, rotation: 180 };
const counter = { index: 3, width: 595, height: 842, rotation: 270 };

const wm = (page, text = "CONFIDENTIAL", fontSize = 48, opacity = 0.15) =>
  stampGhost(page, "watermark", { text, fontSize, margin: 28, opacity, position: 0, total: 1 });

test("裁剪预览：0 留白 = 整页；留白吃满 = 无预览；负值夹到 0", () => {
  assert.deepEqual(cropFrac(portrait, { top: 0, right: 0, bottom: 0, left: 0 }), {
    left: 0,
    top: 0,
    width: 1,
    height: 1,
  });
  // 恰好吃满（>=）在 Rust 侧是错误，这里同样不给预览。
  assert.equal(cropFrac(portrait, { top: 421, right: 0, bottom: 421, left: 0 }), null);
  assert.equal(cropFrac(portrait, { top: 500, right: 400, bottom: 500, left: 400 }), null);
  assert.deepEqual(
    cropFrac(portrait, { top: -10, right: -10, bottom: -10, left: -10 }),
    cropFrac(portrait, { top: 0, right: 0, bottom: 0, left: 0 }),
  );
});

test("裁剪框量的是显示方向：旋转页除以 842×595 而非 595×842", () => {
  const box = cropFrac(rotated, { top: 100, right: 200, bottom: 100, left: 200 });
  assert.ok(box);
  assert.ok(Math.abs(box.left - 200 / 842) < 1e-12);
  assert.ok(Math.abs(box.top - 100 / 595) < 1e-12);
  assert.ok(Math.abs(box.width - (842 - 400) / 842) < 1e-12);
  assert.ok(Math.abs(box.height - (595 - 200) / 595) < 1e-12);
});

test("水印：45° 斜排、基线起点在页面竖直中线上（对齐 apply_stamp 的矩阵）", () => {
  const g = wm(portrait);
  assert.ok(g);
  assert.equal(g.rotateDeg, -45);
  assert.ok(Math.abs(g.top - 0.5) < 1e-12, `f=H/2 → 竖直正中，实际 ${g.top}`);
  // e = W/2 − aw·cos/2，aw = 12×48×0.52 = 299.52 → 起点在中心偏左
  const aw = 12 * 48 * 0.52;
  const cos = Math.cos((45 * Math.PI) / 180);
  assert.ok(Math.abs(g.left - (595 / 2 - (aw * cos) / 2) / 595) < 1e-12);
  assert.ok(g.left < 0.5);
  assert.equal(g.sizeFrac, 48 / 842);
  assert.equal(g.opacity, 0.15);
  assert.equal(g.label, "CONFIDENTIAL");
});

test("水印角度随显示旋转叠加：屏幕角度 = 显示旋转 − 内容 45°", () => {
  assert.equal(wm(rotated).rotateDeg, 45);
  assert.equal(wm(flipped).rotateDeg, 135);
  assert.equal(wm(counter).rotateDeg, 225);
  // 90° 页：基线起点的 x 由 f=H/2 决定 → 落在显示盒水平正中
  const g = wm(rotated);
  assert.ok(Math.abs(g.left - 0.5) < 1e-12);
  assert.equal(g.sizeFrac, 48 / 595, "字号按显示盒高度归一");
});

test("页码：贴底边、横向居中、不旋转", () => {
  const g = stampGhost(portrait, "pageNumbers", {
    text: "", fontSize: 12, margin: 28, opacity: 1, position: 2, total: 10,
  });
  assert.ok(g);
  assert.equal(g.label, "3 / 10");
  assert.equal(g.rotateDeg, 0);
  // f = margin（PDF 底原点）→ 显示里靠下
  assert.ok(g.top > 0.9, `页码应贴底边，实际 top=${g.top}`);
  assert.ok(Math.abs(g.top - (842 - 28) / 842) < 1e-12);
  const aw = "3 / 10".length * 12 * 0.52;
  assert.ok(Math.abs(g.left - (595 - aw) / 2 / 595) < 1e-12);
});

test("夹取与 apply_stamp 一致：字号 4..200、透明度 ≥0.05、页码 margin ≤ H/3", () => {
  assert.equal(wm(portrait, "X", 1).sizeFrac, 4 / 842);
  assert.equal(wm(portrait, "X", 9999).sizeFrac, 200 / 842);
  assert.equal(wm(portrait, "X", 48, 0).opacity, 0.05);
  assert.equal(wm(portrait, "X", 48, 3).opacity, 1);
  const g = stampGhost(portrait, "pageNumbers", {
    text: "", fontSize: 12, margin: 9999, opacity: 1, position: 0, total: 3,
  });
  // margin 夹到 H/3 → top = (H − H/3)/H = 2/3
  assert.ok(Math.abs(g.top - 2 / 3) < 1e-12);
});

test("空文字不出幽灵（Rust 侧也直接 continue）", () => {
  assert.equal(wm(portrait, ""), null);
  assert.equal(wm(portrait, "   "), null);
});

test("字宽按码点数估，与 Rust 的 chars().count() 同口径", () => {
  // "A😀B" 是 3 个码点但 UTF-16 长度 4：用 .length 会把水印起点往左多推一档。
  const g = wm(portrait, "A😀B", 48);
  const aw = 3 * 48 * Math.cos((45 * Math.PI) / 180) * 0.52;
  assert.ok(Math.abs(g.left - (595 / 2 - aw / 2) / 595) < 1e-12);
});

test("分割切点：末页不算切点；每页模式给 n−1 个", () => {
  assert.deepEqual(splitCuts(5, { kind: "everyPage" }), [0, 1, 2, 3]);
  assert.deepEqual(splitCuts(1, { kind: "everyPage" }), []);
  assert.deepEqual(splitCuts(5, { kind: "everyN", n: 2 }), [1, 3]);
  assert.deepEqual(splitCuts(4, { kind: "everyN", n: 2 }), [1]);
  assert.deepEqual(splitCuts(5, { kind: "everyN", n: 1 }), [0, 1, 2, 3]);
  assert.deepEqual(splitCuts(5, { kind: "everyN", n: 0 }), [0, 1, 2, 3]);
  assert.deepEqual(splitCuts(5, { kind: "everyN", n: 9 }), []);
  assert.deepEqual(splitCuts(5, { kind: "ranges", ranges: "1-2,4" }), [1, 3]);
  assert.equal(splitCuts(5, { kind: "ranges", ranges: "9" }), null);
});

test("parseRanges 与 Rust 同语义：空段跳过、缺省补边、越界/反序/非数字即无效", () => {
  assert.deepEqual(parseRanges("1-3, 5, 8-", 10), [[0, 2], [4, 4], [7, 9]]);
  assert.deepEqual(parseRanges(" 1 - 3 ", 10), [[0, 2]]);
  assert.deepEqual(parseRanges("-3", 10), [[0, 2]]);
  assert.deepEqual(parseRanges("7-", 10), [[6, 9]]);
  assert.deepEqual(parseRanges("3,,4", 10), [[2, 2], [3, 3]]);
  assert.deepEqual(parseRanges("2-2", 10), [[1, 1]]);
  assert.equal(parseRanges("", 10), null);
  assert.equal(parseRanges(" , ", 10), null);
  assert.equal(parseRanges("3-1", 10), null);
  assert.equal(parseRanges("0-2", 10), null);
  assert.equal(parseRanges("9-11", 10), null);
  assert.equal(parseRanges("a-b", 10), null);
  assert.equal(parseRanges("1-2-3", 10), null);
  assert.equal(parseRanges("1--2", 10), null);
  assert.equal(parseRanges("1-3", 0), null);
});
