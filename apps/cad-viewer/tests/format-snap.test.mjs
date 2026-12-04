// CAD Viewer 的两组纯逻辑：状态栏数字格式、捕捉命中。
//
// 为什么测这两个：它们是**只靠看起来对**的代码 —— 格式化错一位用户以为是图纸
// 精度问题，捕捉选错一个端点用户以为是自己手抖。二者都不抛错、不进日志。
//
// Node 22.18+ 默认剥类型，这两个模块只 import 了 `type { Scene }`，
// 运行时被擦掉，所以不需要 node_modules 也能跑。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  formatCoord,
  formatCount,
  formatDist,
  formatDuration,
  unitLabel,
} from "../src/lib/format.ts";
import { ENDPOINT, MIDPOINT, nearestSnap } from "../src/lib/snap.ts";

test("$INSUNITS 只认 CAD 图纸真会带的几个码，其余按无单位处理", () => {
  assert.equal(unitLabel(4), "mm");
  assert.equal(unitLabel(6), "m");
  assert.equal(unitLabel(0), ""); // unitless
  assert.equal(unitLabel(undefined), "");
  assert.equal(unitLabel(99), ""); // 未识别码：不编造单位
});

test("坐标按量级选小数位，NaN / Infinity 显示破折号", () => {
  assert.equal(formatCoord(123456, "mm"), "123456 mm");
  assert.equal(formatCoord(1234.56, "mm"), "1234.6 mm");
  assert.equal(formatCoord(12.3456, "mm"), "12.35 mm");
  assert.equal(formatCoord(0.12345, "mm"), "0.123 mm");
  assert.equal(formatCoord(NaN), "—");
  assert.equal(formatCoord(Infinity), "—");
});

test("距离：0 显示成 0，极小值走科学计数法而不是 0.000", () => {
  assert.equal(formatDist(0, "mm"), "0 mm");
  assert.equal(formatDist(0.0001, "mm"), "1.00e-4 mm");
  assert.equal(formatDist(1.5, "mm"), "1.50 mm");
  assert.equal(formatDist(-Infinity), "—");
});

test("计数用 k / M 缩写，非有限值不显示数字", () => {
  assert.equal(formatCount(999), "999");
  assert.equal(formatCount(1500), "1.5k");
  assert.equal(formatCount(2_400_000), "2.4M");
  assert.equal(formatCount(NaN), "—");
});

test("耗时：1 秒以下用毫秒，以上用秒；负数当无效值", () => {
  assert.equal(formatDuration(0), "0ms");
  assert.equal(formatDuration(12.4), "12ms");
  assert.equal(formatDuration(1300), "1.3s");
  assert.equal(formatDuration(-5), "—");
});

/** 造一个捕捉索引：points 是 x,y 交错数组，kinds 与点一一对应。 */
function index(points, kinds) {
  return {
    points: Float32Array.from(points),
    kinds: Uint8Array.from(kinds),
    count: kinds.length,
  };
}

test("捕捉：圈内取最近的点", () => {
  const idx = index([0, 0, 100, 100], [ENDPOINT, ENDPOINT]);
  const hit = nearestSnap(idx, 98, 99, 10);
  assert.deepEqual(hit, { x: 100, y: 100, kind: "endpoint" });
});

test("捕捉：半径外一律不命中（宁可不吸附，也不吸到远处）", () => {
  const idx = index([0, 0], [ENDPOINT]);
  assert.equal(nearestSnap(idx, 50, 50, 10), null);
});

test("捕捉：等距时端点优先于中点（CAD 惯例，也是 kinds 数值大小约定的由来）", () => {
  // kinds[i] >= bestKind 时跳过，所以**数值小**的 ENDPOINT(0) 会把 MIDPOINT(1)
  // 顶掉，且与入列顺序无关。这条约定靠数值大小承载，写反了不会报错，
  // 只会让用户在端点与中点重合处选中中点。
  assert.equal(nearestSnap(index([0, 0, 0, 0], [MIDPOINT, ENDPOINT]), 0, 0, 10).kind, "endpoint");
  assert.equal(nearestSnap(index([0, 0, 0, 0], [ENDPOINT, MIDPOINT]), 0, 0, 10).kind, "endpoint");
});

test("捕捉：空索引返回 null，不抛错", () => {
  assert.equal(nearestSnap(index([], []), 0, 0, 10), null);
});
