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

/* ── 2026-12-19 视觉轮：置信度标记与就地改稿的样式判据 ──
   改动本身没有配测试，这里补的是「别退回整行红框」这条设计意图。 */
const ui = readFileSync(join(here, "..", "ui", "index.html"), "utf8").replace(/\r\n/g, "\n");

test("置信度是左侧内嵌色条，不再给整行描四边", () => {
  assert.match(ui, /li\[data-tier="fair"\]\s*\{\s*box-shadow:\s*inset 2\.5px 0 0 var\(--warning\)/,
    "fair 档的色条不在（或换成了别的粗细/令牌）");
  assert.match(ui, /li\[data-tier="low"\]\s*\{\s*box-shadow:\s*inset 2\.5px 0 0 var\(--red\)/,
    "low 档的色条不在");
  // 旧写法是 border-color: 整行四边上色，扫描件满屏红黄框读不下去，这才是当初改掉的点。
  assert.doesNotMatch(ui, /li\[data-tier="(?:fair|low)"\]\s*\{\s*border-color:/,
    "退回整行描边了 —— 低置信度行会变成报错墙");
});

test("校对区的圆角引用母版档位，没有残留字面像素", () => {
  const block = ui.slice(ui.indexOf(".proofread-stage"), ui.indexOf(".proofread-lines li[data-edited]"));
  const literals = [...block.matchAll(/border-radius:\s*[^;{}]*?\d+(?:\.\d+)?px/g)]
    .filter((m) => !m[0].includes("var("));
  assert.deepEqual(literals, [], `圆角请写 var(--radius-N)（闸门 radius-band 同源判据）：${literals.map((m) => m[0]).join("; ")}`);
  for (const [sel, tok] of [[".proofread-stage", "--radius-10"], [".proofread-box", "--radius-4"],
    ["li", "--radius-7"], [".proofread-input", "--radius-6"]]) {
    assert.ok(block.includes(`var(${tok})`), `${sel} 没引用 ${tok}`);
  }
  assert.match(ui, /#drop \.drop-cta[^{}]*\{[^}]*border-radius:\s*var\(--radius-8\)/s, "空态主按钮圆角没走档位");
});

test("校对区的过渡全走时长令牌，聚焦态有可见环", () => {
  const block = ui.slice(ui.indexOf(".proofread-stage"), ui.indexOf(".proofread-lines li[data-edited]"));
  const bad = [...block.matchAll(/transition:[^;{}]+/g)].filter((m) => /\d+(?:\.\d+)?m?s/.test(m[0]) && !m[0].includes("var(--dur-"));
  assert.deepEqual(bad, [], `写死时长会绕掉减动效档：${bad.map((m) => m[0]).join("; ")}`);
  assert.match(ui, /\.proofread-input:focus\s*\{[^}]*box-shadow:\s*0 0 0 3px var\(--accent-muted/,
    "就地改稿的输入框平时像正文，聚焦必须浮出可见环");
  assert.match(ui, /\.progress i\s*\{[^}]*transition:\s*width var\(--dur-state\)/,
    "进度条推进走 --dur-state，减动效时才压得住");
});
