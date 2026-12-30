// Guideline 4 回归锁：0.2.26 被拒「windows that cut off text」。
// 矮窗（minHeight 600）里弹窗必须能滚、三栏不能挤破、状态栏只省略摘要且
// 窄窗收掉次要计数，右上购买徽标永远留在视口内（同时守 2.1(b)）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("对话框遮罩可纵向滚动，弹窗用 auto margin 兜底居中", () => {
  const css = read("../src/app.css");
  assert.match(css, /\.modal-mask\s*\{[^}]*overflow-y:\s*auto/s);
  assert.match(css, /\.modal-mask\s*\{[^}]*padding:\s*24px/s);
  assert.match(css, /\.modal\s*\{[^}]*margin:\s*auto 0/s);
  assert.match(css, /\.modal\s*\{[^}]*overflow-wrap:\s*break-word/s);
});

test("About 三栏允许收缩，不留被裁的长文本", () => {
  const css = read("../src/app.css");
  assert.match(css, /\.about-cols\s*\{[^}]*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s);
  assert.match(css, /\.about-col\s*\{[^}]*min-width:\s*0/s);
  assert.match(css, /\.gpl-note\s*\{[^}]*overflow-wrap:\s*anywhere/s);
});

test("状态栏摘要可省略，窄窗隐藏次要计数与布局标签滚动", () => {
  const css = read("../src/app.css");
  const app = read("../src/App.svelte");
  assert.match(css, /\.status-item\.status-info\s*\{[^}]*text-overflow:\s*ellipsis/s);
  assert.match(css, /\.statusbar\s+\.status-opt\s*\{\s*display:\s*none;/);
  assert.match(css, /\.layout-tabs\s*\{[^}]*min-width:\s*0/s);
  assert.match(app, /class="status-item mono status-opt"/);
  assert.match(app, /class="badge-license"/);
});

test("弹窗高度不超过视口且 About 加宽，矮窗下不截断正文", () => {
  const css = read("../src/app.css");
  const about = read("../src/components/AboutDialog.svelte");
  assert.match(css, /\.modal\s*\{[^}]*max-height:\s*calc\(100vh - 48px\)/s);
  assert.match(css, /\.modal\s*\{[^}]*overflow-y:\s*auto/s);
  assert.match(css, /\.about-modal\s*\{[^}]*width:\s*460px/s);
  assert.match(about, /class="modal about-modal"/);
  assert.match(css, /@media \(max-height:\s*680px\)/);
});

test("测量/校准横幅允许换行且限制在画布宽度内，状态栏与空态矮窗不截字", () => {
  const css = read("../src/app.css");
  assert.match(css, /\.measure-banner\s*\{[^}]*max-width:\s*calc\(100% - 24px\)/s);
  assert.match(css, /\.measure-banner\s*\{[^}]*white-space:\s*normal/s);
  assert.match(css, /\.empty\s*\{[^}]*overflow-y:\s*auto/s);
  assert.match(css, /@media \(max-width:\s*1040px\)/);
});
