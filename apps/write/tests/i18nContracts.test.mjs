// Write 的 i18n 与窄窗入口契约（零依赖、静态）。
//
// 1.5.5 实测：状态栏露出 `status.draftSavedAt` 原始键；900×600 时顶栏收起
// 次级按钮，打字机开关没有替代入口。这条测试锁两件事：
//   1) 状态栏/视图切换用到的键在 zh/en 两侧都存在；
//   2) 打字机有菜单入口，且前端有对应分支。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

const KEYS = [
  "status.draftSavedAt",
  "status.unsaved",
  "toolbar.richView",
  "toolbar.editView",
  "toolbar.preview",
  "dashboard.totalWords",
  "toolbar.typewriter",
];

function lookup(dictPath, path) {
  const dict = read(dictPath);
  const parts = path.split(".");
  let idx = 0;
  for (const p of parts) {
    const m = dict.indexOf(`${p}:`, idx);
    if (m < 0) return false;
    idx = m + p.length + 1;
  }
  return true;
}

test("状态栏与视图切换的键在中英文字典里都存在", () => {
  for (const key of KEYS) {
    assert.ok(lookup("src/i18n/zh.ts", key), `zh 缺少 ${key}`);
    assert.ok(lookup("src/i18n/en.ts", key), `en 缺少 ${key}`);
  }
});

test("打字机在窄窗有菜单入口，前端能响应", () => {
  const rust = read("src-tauri/src/lib.rs");
  assert.match(rust, /"toggle-typewriter"/);
  const app = read("src/App.tsx");
  assert.match(app, /case "toggle-typewriter": setTypewriter\(\(v\) => !v\);/);
});
