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

test("Journal 开启 Overlay 原生无边框顶栏、拖拽权限、平台留白与星期眉标", () => {
  const conf = read("src-tauri/tauri.conf.json");
  assert.match(conf, /"titleBarStyle":\s*"Overlay"/);
  assert.match(conf, /"hiddenTitle":\s*true/);
  const cap = read("src-tauri/capabilities/default.json");
  assert.match(cap, /"core:window:allow-start-dragging"/);
  const main = read("src/main.tsx");
  assert.match(main, /classList\.add\("is-mac"\)/);
  const ed = read("src/components/Editor.tsx");
  assert.match(ed, /className="editor-weekday"/);
  const css = read("src/styles/global.css");
  assert.match(css, /width:\s*232px;/);
  assert.match(css, /html\.is-mac \.sidebar/);
  assert.match(css, /@keyframes jn-view-in/);
});

test("心情显示层改用统一 16px 线性 SVG，保留 mood key 且不再使用原生 Emoji", () => {
  const picker = read("src/components/MoodPicker.tsx");
  assert.match(picker, /aria-pressed=\{selected === m\.key\}/);
  assert.match(picker, /<MoodIcon mood=\{m\.key\} size=\{16\} \/>/);
  assert.doesNotMatch(picker, /😀|😐|😢|😡|😴|❓/);
  const icon = read("src/components/MoodIcon.tsx");
  assert.match(icon, /stroke="currentColor"/);
  assert.match(icon, /viewBox="0 0 24 24"/);
  assert.match(icon, /MOOD_KEYS[^=]*=\s*\["happy",\s*"neutral",\s*"sad",\s*"angry",\s*"tired",\s*"custom"\]/);
  for (const file of ["Calendar.tsx", "Timeline.tsx", "SearchView.tsx"]) {
    const src = read("src/components/" + file);
    assert.match(src, /<MoodIcon mood=/, `${file} renders MoodIcon`);
    assert.doesNotMatch(src, /😀|😐|😢|😡|😴|❓/, `${file} has no native mood emoji`);
  }
  const types = read("src/types/index.ts");
  assert.doesNotMatch(types, /emoji:/);
  const css = read("src/styles/global.css");
  assert.match(css, /\.mood-btn\.active\s*\{[^}]*color:\s*var\(--accent\)/s);
  assert.match(css, /\.mood-icon\s*\{[^}]*display:\s*block/s);
});
