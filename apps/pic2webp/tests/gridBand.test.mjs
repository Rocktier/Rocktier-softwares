// §二-2 ②「主画布聚合读数」（Pic2WebP）的接线判据：这批省了多少必须就在
// 网格上方，而且只有一套数——带子是右栏读数的**抄写员**，不是第二个计算器。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "..", p), "utf8").replace(/\r\n/g, "\n");

const html = read("src/index.html");
const app = read("src/app.js");
const css = read("src/styles/macos.css");
const i18n = read("src/i18n.js");

const en = i18n.slice(i18n.indexOf("  en: {"), i18n.indexOf("  zh: {"));
const zh = i18n.slice(i18n.indexOf("  zh: {"));
const bandFn = app.slice(app.indexOf("function updateBand()"));
const bandBody = bandFn.slice(0, bandFn.indexOf("\n}"));

test("读数带排在网格之前，三件数据都在", () => {
  const band = html.indexOf('class="band"');
  const grid = html.indexOf('id="file-list"');
  assert.notEqual(band, -1, "index.html 没有 .band");
  assert.ok(band < grid, "带子必须在网格之上，否则又被列表挤下去");
  for (const id of ["band-saved", "band-count", "band-out"]) {
    assert.ok(html.includes(`id="${id}"`), `带子缺 ${id}`);
  }
  assert.match(html, /id="band" hidden/, "空列表时带子应当整条隐藏");
});

test("带子只抄不算：同一数字不许有两套推导", () => {
  assert.match(bandBody, /bandSaved\.textContent = statSaved \? statSaved\.textContent : "—"/,
    "总节省没有直接抄 stat-saved —— 两处迟早对不上");
  assert.match(bandBody, /band\.hidden = files\.length === 0;/, "带子的显隐没跟着列表");
  assert.doesNotMatch(bandBody, /reduce\(/, "updateBand 自己又算了一遍总量");
  assert.match(app, /updateBand\(\); \/\/ 带上的张数与右栏同源/, "右栏刷新时没顺带刷带子");
  assert.match(app, /updateBand\(\); \/\/ 带上那截输出落点也是同一件事/,
    "换输出目录后带子还在显示旧落点");
});

test("右栏 Batch 退成折叠明细，动作按钮留在折叠之外", () => {
  const open = html.indexOf('<details class="insp-fold">');
  const close = html.indexOf("</details>", open);
  assert.notEqual(open, -1, "Batch 读数没有折叠块");
  assert.ok(html.includes('id="stat-saved"'), "stat-saved 节点被删了 —— 带子就没了抄写源");
  const saved = html.indexOf('id="stat-saved"');
  assert.ok(saved > open && saved < close, "stat-saved 应落在折叠块内");
  for (const id of ["open-out-dir", "retry-all-btn", "export-failed-btn", "fail-toggle"]) {
    const at = html.indexOf(`id="${id}"`);
    assert.ok(at > close, `${id} 被埋进折叠里 —— 动作不能靠展开才能看见`);
  }
});

test("带子的样式与文案齐备", () => {
  const block = css.slice(css.indexOf(".band {"), css.indexOf(".file-item {"));
  assert.notEqual(block.length, 0, "macos.css 缺 .band");
  assert.equal((block.match(/font-variant-numeric: tabular-nums/g) ?? []).length >= 2, true,
    "带子里的数字类必须等宽，否则跑批次时数字乱跳");
  assert.match(css, /\.insp-fold summary::before \{/, "折叠块没有自绘三角");
  assert.match(css, /\.insp-fold\[open\] summary::before/, "展开态没有转三角");
  for (const k of ["band-cap", "band-count"]) {
    assert.equal((en.match(new RegExp(`"${k}":`)) ?? []).length, 1, `en 缺 ${k}`);
    assert.equal((zh.match(new RegExp(`"${k}":`)) ?? []).length, 1, `zh 缺 ${k}`);
  }
});
