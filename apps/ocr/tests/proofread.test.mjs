// OCR 图文校对：置信度分档 / blocks 展平 / 坐标换算。
// 前端无构建步骤，纯逻辑用 node --test 直接跑（与 command-palette.test.mjs 同款）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import "../ui/proofread.js";
const { confidenceTier, flattenBlocks, suspiciousLines, boxRect } = globalThis.FamilyProofread;
const here = dirname(fileURLToPath(import.meta.url));

test("置信度三档：0.9 / 0.75 两个边界落在正确的档", () => {
  assert.equal(confidenceTier(0.96), "good");
  assert.equal(confidenceTier(0.9), "good");
  assert.equal(confidenceTier(0.89), "fair");
  assert.equal(confidenceTier(0.75), "fair");
  assert.equal(confidenceTier(0.74), "low");
  assert.equal(confidenceTier("bad"), "low");
});

test("跨页展平：空文本行不进列表，key 带页码与行号", () => {
  const pages = [
    [{ text: "第一页", score: 0.98, box: [[0, 0], [10, 0], [10, 10], [0, 10]] }],
    [{ text: "", score: 0.5, box: [] }, { text: "第二页", score: 0.6, box: [] }],
  ];
  const lines = flattenBlocks(pages);
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map((l) => l.key), ["0:0", "1:1"]);
  assert.equal(lines[0].tier, "good");
  assert.equal(lines[1].tier, "low");
});

test("待复核行只收 fair / low", () => {
  const lines = flattenBlocks([[
    { text: "a", score: 0.99, box: [] },
    { text: "b", score: 0.8, box: [] },
    { text: "c", score: 0.4, box: [] },
  ]]);
  assert.deepEqual(suspiciousLines(lines).map((l) => l.text), ["b", "c"]);
});

test("四点框转百分比：点序打乱也取外接矩形", () => {
  const r = boxRect([[200, 100], [100, 100], [100, 50], [200, 50]], 1000, 500);
  assert.equal(r.left, 10);
  assert.equal(r.top, 10);
  assert.equal(r.width, 10);
  assert.equal(r.height, 10);
});

test("非法框返回 null，不把 NaN 写进 CSS", () => {
  assert.equal(boxRect([], 100, 100), null);
  assert.equal(boxRect([[0, 0], [1, 1]], 100, 100), null);
  assert.equal(boxRect([[0, 0], [1, 0], [1, 1], [0, 1]], 0, 100), null);
});

test("源文件保持家族 IIFE 形状（无 import/export，直发静态目录能跑）", () => {
  const src = readFileSync(join(here, "..", "ui", "proofread.js"), "utf8");
  assert.match(src, /global\.FamilyProofread\s*=/);
  assert.match(src, /typeof globalThis/);
  assert.doesNotMatch(src, /^\s*(import|export)\s/m);
});
