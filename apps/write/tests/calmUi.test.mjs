// Write 沉静写作台排版契约（对标 iA Writer / Ulysses）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("三视图统一为 720px 黄金稿纸栏", () => {
  const appCss = read("src/styles/app.css");
  const mdCss = read("src/styles/markdown.css");
  assert.match(appCss, /\.editor-scroll > \.cm-root\s*\{[^}]*max-width:\s*720px;/s);
  assert.match(appCss, /\.rich-editor\s*\{[^}]*max-width:\s*720px;/s);
  assert.match(mdCss, /\.md-viewer\s*\{[^}]*max-width:\s*720px;/s);
});

test("富文本正文改用左对齐避免英文白河，工具条与状态条常态轻声退后", () => {
  const appCss = read("src/styles/app.css");
  assert.match(appCss, /\.rich-editor p\s*\{[^}]*text-align:\s*start;/s);
  assert.doesNotMatch(appCss, /\.rich-editor p\s*\{[^}]*text-align:\s*justify;/s);
  assert.match(appCss, /\.rt-toolbar:hover,\s*\.rt-toolbar:focus-within\s*\{\s*opacity:\s*1;/);
  assert.match(appCss, /\.status-bar:hover,\s*\.status-bar:focus-within\s*\{\s*opacity:\s*1;/);
});

test("源码编辑器底部留足 42vh 呼吸空间", () => {
  const editor = read("src/components/Editor.tsx");
  assert.match(editor, /padding:\s*"68px 48px 42vh"/);
});

test("打字隐退外框零重渲染且不引起布局抖动，侧栏圆角走令牌", () => {
  const app = read("src/App.tsx");
  assert.match(app, /data-typing/);
  assert.match(app, /ref=\{shellRef\}/);
  const appCss = read("src/styles/app.css");
  assert.match(appCss, /\.app-shell\[data-typing="true"\] \.topbar/);
  assert.match(appCss, /\.chapter-row\[aria-current="true"\] \.chapter-item\s*\{[^}]*border-radius:\s*var\(--radius-8\);/s);
  assert.match(appCss, /overscroll-behavior:\s*contain/);
});

test("富文本格式条改为选区悬浮气泡并限制在视口内", () => {
  const css = read("src/styles/app.css");
  assert.match(css, /\.rt-toolbar\s*\{[^}]*position:\s*fixed;/s);
  assert.match(css, /\.rt-toolbar\s*\{[^}]*max-width:\s*calc\(100vw - 16px\);/s);
  const bar = read("src/components/RichTextToolbar.tsx");
  assert.match(bar, /selection\.empty \|\| !editor\.isFocused/);
  assert.match(bar, /coordsAtPos\?\.\(selection\.from\)/);
  assert.match(bar, /window\.innerWidth/);
  assert.match(bar, /window\.innerHeight/);
});
