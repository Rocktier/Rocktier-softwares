// CAD 连续测量：多段线 / 面积 / 夹角 / 弧长。
// 纯几何，不需要 node_modules（Node 22 剥类型）。
import { test } from "node:test";
import assert from "node:assert/strict";

import { polylineLength, polygonArea, angleAt, arcLength, chainSummary } from "../src/lib/measure.ts";

const P = (x, y) => ({ x, y });
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test("多段线：直角折线累计两段长度，重合点不加长度", () => {
  assert.equal(polylineLength([P(0, 0), P(3, 0), P(3, 4)]), 7);
  assert.equal(polylineLength([P(0, 0), P(0, 0), P(0, 0)]), 0);
  assert.equal(polylineLength([]), 0);
});

test("鞋带公式：正方形 10×10 面积 100，点序反向同值", () => {
  const sq = [P(0, 0), P(10, 0), P(10, 10), P(0, 10)];
  assert.equal(polygonArea(sq), 100);
  assert.equal(polygonArea([...sq].reverse()), 100);
});

test("不足三点没有面积", () => {
  assert.equal(polygonArea([P(0, 0), P(1, 1)]), 0);
  assert.equal(polygonArea([]), 0);
});

test("夹角：直角 90，平角 180，重合点 0", () => {
  assert.ok(near(angleAt(P(0, 0), P(1, 0), P(1, 1)), 90));
  assert.ok(near(angleAt(P(0, 0), P(1, 0), P(2, 0)), 180));
  assert.equal(angleAt(P(1, 0), P(1, 0), P(2, 0)), 0);
});

test("弧长：90° 半 angle，跨 0 点也取短弧", () => {
  assert.ok(near(arcLength(2, 0, 90), Math.PI));
  assert.ok(near(arcLength(2, 350, 10), (2 * 20 * Math.PI) / 180));
  assert.equal(arcLength(0, 0, 90), 0);
  assert.equal(arcLength(-2, 0, 90), Math.PI);
});

test("汇总：一次给出段数、总长、面积与各拐角", () => {
  const r = chainSummary([P(0, 0), P(4, 0), P(4, 3), P(0, 3)]);
  assert.equal(r.segments, 3);
  assert.equal(r.length, 11); // 4 + 3 + 4
  assert.equal(r.area, 12);
  assert.equal(r.angles.length, 2);
  assert.ok(near(r.angles[0], 90));
});

test("汇总：两点时面积为零、无夹角，退化点不算段", () => {
  const r = chainSummary([P(0, 0), P(1, 1)]);
  assert.equal(r.area, 0);
  assert.deepEqual(r.angles, []);
  assert.equal(r.segments, 1);
  const dup = chainSummary([P(0, 0), P(0, 0), P(1, 0)]);
  assert.equal(dup.segments, 1);
});
