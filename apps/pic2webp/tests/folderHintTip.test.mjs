// §二-2 ①「提示归位」的接线判据（Pic2WebP 版）：本款右栏没有说明书段落，
// 噪音在网格顶部那条常驻警告。它讲的是「添加文件夹」的后果，所以必须回到
// 那个按钮的 tooltip；真正的事件反馈（AVIF 回落、批量告警）仍留在原位。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "..", p), "utf8").replace(/\r\n/g, "\n");

const html = read("src/index.html");
const app = read("src/app.js");
const i18n = read("src/i18n.js");

const en = i18n.slice(i18n.indexOf("  en: {"), i18n.indexOf("  zh: {"));
const zh = i18n.slice(i18n.indexOf("  zh: {"));

test("网格顶部不再常驻那条递归说明", () => {
  assert.doesNotMatch(html, /id="folder-hint"/, "#folder-hint 还在网格上方占一行");
  assert.doesNotMatch(app, /getElementById\("folder-hint"\)/, "JS 仍在找那个已删掉的节点");
});

test("说明改挂「添加文件夹」按钮，且只在真跳过时说", () => {
  assert.match(app, /function syncFolderTip\(\)/, "没有 syncFolderTip");
  assert.match(app, /btn\.title = folderSkipped \? t\("folder-hint"\) : t\("folder-tip"\)/,
    "tooltip 没有按 folderSkipped 二选一 —— 递归开着时这句会与设置相反");
  assert.match(app, /folderSkipped = !yes;/, "用户答否时没记下「确实跳过了」");
  assert.match(app, /folderSkipped = false;\n  syncFolderTip\(\);/, "清空列表后旧提示没撤");
  assert.match(app, /if \(recursiveWanted\) folderSkipped = false; syncFolderTip\(\);/,
    "⋯ 菜单开启递归后没重刷 tooltip");
});

test("tooltip 文案两语齐备，切语言会重刷", () => {
  assert.equal((en.match(/"folder-tip":/g) ?? []).length, 1, "en 缺 folder-tip");
  assert.equal((zh.match(/"folder-tip":/g) ?? []).length, 1, "zh 缺 folder-tip");
  assert.equal((en.match(/"folder-hint":/g) ?? []).length, 1, "folder-hint 不该被删掉");
  assert.match(app, /renderFiles\(\);\n  syncFolderTip\(\);/, "初始化没写 tooltip，按钮会裸奔");
  // 末尾那个是重渲染动态文本的主监听器（前面那个只管语言按钮自己）。
  const lang = app.slice(app.lastIndexOf('addEventListener("lang-changed"'));
  assert.match(lang.slice(0, 900), /syncFolderTip\(\);/, "切语言后 tooltip 仍是旧语言");
});

test("HTML 里不再写死英文 title，事件反馈照旧留着", () => {
  assert.doesNotMatch(html, /id="folder-btn"[^>]*title="/, "按钮 title 写死英文字面量，切语言不跟着变");
  assert.match(html, /id="format-notice"[^>]*role="status"/, "AVIF 回落是一次性反馈，不该被顺手删掉");
  assert.match(app, /warn\.className = "hint warn"/, "批量告警仍是事件反馈");
});
