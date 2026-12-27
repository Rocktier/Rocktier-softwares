// B2：闭合多边形面积 / 单位换算 / 比例校准 / 图纸文字索引与查找。
// 纯逻辑，不需要 node_modules（Node 22+ 剥类型）。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  polygonArea,
  convertLength,
  convertArea,
  makeCalibration,
  isCalibration,
  calibratedLength,
  areaDisplay,
  baseLengthUnit,
  AREA_UNIT_LABELS,
} from "../src/lib/measure.ts";
import { buildTextIndex, searchTextIndex, textBBox } from "../src/lib/search.ts";

const P = (x, y) => ({ x, y });
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

function text(over = {}) {
  return {
    layout: 0,
    layer: 0,
    x: 0,
    y: 0,
    h: 10,
    rot: 0,
    r: 255,
    g: 255,
    b: 255,
    a: 0,
    ha: 0,
    va: 0,
    text: "Room",
    ...over,
  };
}

/* ------------------------------------------------------------ 面积（Shoelace） */

test("B2 鞋带：三角形、L 形与退化多边形", () => {
  assert.equal(polygonArea([P(0, 0), P(4, 0), P(0, 3)]), 6);
  const L = [P(0, 0), P(4, 0), P(4, 2), P(2, 2), P(2, 4), P(0, 4)];
  assert.equal(polygonArea(L), 12);
  assert.equal(polygonArea([P(0, 0), P(0, 0), P(5, 0)]), 0);
});

/* ------------------------------------------------------------ 单位换算 */

test("B2 长度换算：mm / m / ft / in 互相换算", () => {
  assert.ok(near(convertLength(1, "m", "mm"), 1000));
  assert.ok(near(convertLength(1000, "mm", "m"), 1));
  assert.ok(near(convertLength(1, "ft", "in"), 12, 1e-9));
  assert.ok(near(convertLength(304.8, "mm", "ft"), 1, 1e-9));
  assert.equal(convertLength(NaN, "mm", "m"), 0);
});

test("B2 面积换算：1 m² = 1e6 mm² = 10.7639 ft²；1 ft² = 92903.04 mm²", () => {
  assert.ok(near(convertArea(1, "m", "mm2"), 1e6, 1e-6));
  assert.ok(near(convertArea(1e6, "mm", "m2"), 1, 1e-9));
  assert.ok(near(convertArea(1, "m", "ft2"), 10.7639104167, 1e-6));
  assert.ok(near(convertArea(1, "ft", "mm2"), 92903.04, 1e-6));
  assert.ok(near(convertArea(1, "ft", "m2"), 0.09290304, 1e-9));
  assert.deepEqual(AREA_UNIT_LABELS, { mm2: "mm²", m2: "m²", ft2: "ft²" });
});

/* ------------------------------------------------------------ 比例校准 */

test("B2 校准：图上 100 单位对应 900 mm → 距离 ×9、面积 ×81", () => {
  const cal = makeCalibration(100, 900, "mm");
  assert.ok(cal);
  assert.ok(near(cal.factor, 9));
  assert.ok(isCalibration(cal));
  assert.ok(near(calibratedLength(50, cal).value, 450));
  assert.equal(calibratedLength(50, cal).unit, "mm");
  // 未校准保持原值、不带物理单位
  assert.deepEqual(calibratedLength(50, null), { value: 50, unit: null });

  // 原始面积 100 世界单位² → 8100 mm² = 0.0081 m²
  const mm2 = areaDisplay(100, "mm2", cal, undefined);
  assert.ok(near(mm2.value, 8100));
  assert.equal(mm2.label, "mm²");
  const m2 = areaDisplay(100, "m2", cal, undefined);
  assert.ok(near(m2.value, 0.0081));
  const ft2 = areaDisplay(100, "ft2", cal, undefined);
  assert.ok(near(ft2.value, 8100 / 92903.04, 1e-9));
});

test("B2 校准：非法输入不被接受，坏存储数据被拒绝", () => {
  assert.equal(makeCalibration(0, 900, "mm"), null);
  assert.equal(makeCalibration(100, 0, "mm"), null);
  assert.equal(makeCalibration(100, -1, "mm"), null);
  assert.equal(makeCalibration(NaN, 900, "mm"), null);
  assert.equal(makeCalibration(100, 900, "bogus"), null);
  assert.equal(isCalibration({ factor: -1, unit: "mm" }), false);
  assert.equal(isCalibration({ realLength: 1, rawLength: 1, factor: 1, unit: "parsec" }), false);
  assert.equal(isCalibration({ realLength: 1, rawLength: 1, factor: 1, unit: "mm" }), true);
});

test("B2 未校准面积按图纸声明单位换算，未声明时按 mm 计", () => {
  assert.equal(baseLengthUnit(4), "mm");
  assert.equal(baseLengthUnit(6), "m");
  assert.equal(baseLengthUnit(2), "ft");
  assert.equal(baseLengthUnit(0), "mm");
  // 1 m² 的图纸面积（raw = 1，insunits=6）切到 mm² = 1e6
  assert.ok(near(areaDisplay(1, "mm2", null, 6).value, 1e6));
  // 未声明单位：raw 1 → 1 mm²
  assert.ok(near(areaDisplay(1, "mm2", null, 0).value, 1));
  // 校准过 m 为单位的边后，raw 1 → 1 m² → ft²
  const cal = makeCalibration(1, 1, "m");
  assert.ok(near(areaDisplay(1, "ft2", cal, 0).value, 10.7639104167, 1e-6));
});

/* ------------------------------------------------------------ 文字索引与查找 */

test("B2 文字包围盒：左对齐锚点在最左，旋转 90° 后宽高互换", () => {
  const box = textBBox(text({ x: 100, y: 50, h: 10, ha: 0, va: 0, text: "AB" }));
  assert.ok(near(box.minX, 100));
  assert.ok(box.maxX > 100);
  assert.ok(box.maxY >= 50);
  assert.ok(box.minY < 50);

  const centered = textBBox(text({ x: 100, y: 50, h: 10, ha: 1, va: 2, text: "AB" }));
  assert.ok(near((centered.minX + centered.maxX) / 2, 100));
  assert.ok(near((centered.minY + centered.maxY) / 2, 50));

  const flat = textBBox(text({ x: 0, y: 0, h: 10, ha: 0, va: 0, text: "AB" }));
  const rot = textBBox(text({ x: 0, y: 0, h: 10, ha: 0, va: 0, text: "AB", rot: 90 }));
  assert.ok(near(rot.maxY - rot.minY, flat.maxX - flat.minX, 1e-6));
  assert.ok(near(rot.maxX - rot.minX, flat.maxY - flat.minY, 1e-6));
});

test("B2 索引：只收当前布局、可见图层、非空白文字", () => {
  const texts = [
    text({ layout: 0, layer: 0, text: "FIRE DOOR" }),
    text({ layout: 1, layer: 0, text: "OTHER LAYOUT" }),
    text({ layout: 0, layer: 7, text: "HIDDEN LAYER" }),
    text({ layout: 0, layer: 0, text: "   \n  " }),
    text({ layout: 0, layer: 1, text: "EXIT SIGN" }),
  ];
  const hidden = { has: (l) => l === 7 };
  const idx = buildTextIndex(texts, 0, hidden);
  assert.deepEqual(idx.entries.map((e) => e.text), ["FIRE DOOR", "EXIT SIGN"]);
  assert.deepEqual(idx.entries.map((e) => e.id), [0, 4]);
});

test("B2 查找：子串大小写不敏感，完整/靠前/词边界分数更高", () => {
  const texts = [
    text({ text: "DOOR SWING" }),
    text({ text: "Fire Door" }),
    text({ text: "corridor" }),
  ];
  const idx = buildTextIndex(texts, 0);
  const res = searchTextIndex(idx, "door");
  assert.equal(res.length, 2);
  // 词首命中（位置 0）压过中词命中（"Fire Door" 的位置 5）
  assert.equal(res[0].text, "DOOR SWING");
  assert.equal(res[0].kind, "substring");
  assert.deepEqual(res[0].ranges, [[0, 4]]);
  assert.equal(res[1].text, "Fire Door");
  assert.deepEqual(res[1].ranges, [[5, 9]]);
  assert.deepEqual(searchTextIndex(idx, ""), []);
  assert.deepEqual(searchTextIndex(idx, "  "), []);
});

test("B2 查找：模糊匹配按字符顺序命中并返回区间", () => {
  const texts = [text({ text: "Kitchen - North Wall" }), text({ text: "Bedroom" })];
  const idx = buildTextIndex(texts, 0);
  assert.deepEqual(searchTextIndex(idx, "zzz"), []);
  const res = searchTextIndex(idx, "ktn");
  assert.equal(res.length, 1);
  assert.equal(res[0].text, "Kitchen - North Wall");
  assert.equal(res[0].kind, "fuzzy");
  // 命中 K(0) T(2? K i t c h e n -> t=2) N(8? K i t c h e n space - space N=10)
  assert.equal(res[0].ranges.length, 3);
  assert.equal(res[0].ranges[0][0], 0);
  assert.equal(texts[0].text[res[0].ranges[1][0]].toLowerCase(), "t");
  assert.equal(texts[0].text[res[0].ranges[2][0]].toLowerCase(), "n");
});

test("B2 查找：多词查询要求每个词都命中，支持中英混合与 limit", () => {
  const texts = [
    text({ text: "防火门 FM-01" }),
    text({ text: "FIRE DOOR" }),
    text({ text: "消防" }),
    text({ text: "ROOM" }),
  ];
  const idx = buildTextIndex(texts, 0);
  const zh = searchTextIndex(idx, "防火");
  assert.equal(zh.length, 1);
  assert.equal(zh[0].text, "防火门 FM-01");
  const multi = searchTextIndex(idx, "防火 fm");
  assert.equal(multi.length, 1);
  assert.equal(multi[0].kind, "substring");
  assert.equal(multi[0].ranges.length, 2);
  const all = searchTextIndex(idx, "o");
  assert.equal(all.length, 2); // FIRE DOOR + ROOM
  assert.equal(searchTextIndex(idx, "o", 1).length, 1);
});
