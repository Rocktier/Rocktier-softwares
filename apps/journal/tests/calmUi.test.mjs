// Journal 沉静纸页排版契约（对标 Day One / Apple Journal）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("编辑区去除了四面硬边框并居中为 740px 无框纸页", () => {
  const css = read("src/styles/global.css");
  assert.match(css, /\.editor\s*\{[^}]*max-width:\s*740px;[^}]*margin:\s*0 auto;/s);
  assert.match(css, /\.editor-body\s*\{[^}]*border:\s*0;/s);
  assert.match(css, /\.editor-date\s*\{[^}]*font-family:\s*var\(--font-serif\);/s);
});

test("完成按钮去除警报红框，心情按钮移除歪斜 ::after 圆点并补 aria-pressed", () => {
  const css = read("src/styles/global.css");
  assert.doesNotMatch(css, /\.editor-done\.dirty\s*\{[^}]*var\(--red\)/s);
  assert.doesNotMatch(css, /\.mood-btn\.active::after/);
  const mood = read("src/components/MoodPicker.tsx");
  assert.match(mood, /aria-pressed=\{selected === m\.key\}/);
});

test("正文采用衬线排版且工具条常态轻声退后", () => {
  const css = read("src/styles/global.css");
  assert.match(css, /\.ProseMirror\s*\{[^}]*font-family:\s*var\(--font-serif\);/s);
  assert.match(css, /\.jeditor-toolbar:hover,\s*\.jeditor-toolbar:focus-within\s*\{\s*opacity:\s*1;/);
});
