/**
 * 命令面板的过滤与导航单测。
 *
 * 跑法：node --experimental-strip-types --test packages/core-ui/tests/*.test.ts
 *
 * 这两条纯函数是 8 款共用的，写错一次全家族一起错，所以钉得细一点。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  filterCommands,
  moveActive,
  type PaletteCommand,
} from "../src/command-palette.ts";

const cmds: PaletteCommand[] = [
  { id: "save", title: "保存", hint: "⌘S", keywords: ["save"], group: "文件", run: () => {} },
  { id: "export-pdf", title: "导出 PDF", hint: "⌘⇧P", keywords: ["export", "pdf"], group: "文件", run: () => {} },
  { id: "theme", title: "切换主题", keywords: ["theme", "dark", "light"], group: "外观", run: () => {} },
  { id: "lang", title: "切换语言", keywords: ["language", "locale"], group: "外观", run: () => {} },
];

test("空查询返回全部且保持原顺序", () => {
  assert.deepEqual(filterCommands(cmds, ""), cmds);
  assert.deepEqual(filterCommands(cmds, "   "), cmds);
});

test("中文子串匹配", () => {
  assert.deepEqual(filterCommands(cmds, "主题").map((c) => c.id), ["theme"]);
  assert.deepEqual(filterCommands(cmds, "切换").map((c) => c.id), ["theme", "lang"]);
});

test("英文别名匹配（界面是中文，但用户可能用英文搜）", () => {
  assert.deepEqual(filterCommands(cmds, "theme").map((c) => c.id), ["theme"]);
  assert.deepEqual(filterCommands(cmds, "PDF").map((c) => c.id), ["export-pdf"]);
});

test("多词按 AND：两个词都要命中同一条", () => {
  assert.deepEqual(filterCommands(cmds, "导出 pdf").map((c) => c.id), ["export-pdf"]);
  // 「导出 主题」没有一条同时含两词
  assert.deepEqual(filterCommands(cmds, "导出 主题"), []);
});

test("大小写不敏感，且能命中快捷键提示", () => {
  assert.deepEqual(filterCommands(cmds, "⌘s").map((c) => c.id), ["save"]);
});

test("无结果返回空数组，不抛", () => {
  assert.deepEqual(filterCommands(cmds, "不存在的命令"), []);
});

test("moveActive：两端循环", () => {
  assert.equal(moveActive(0, 1, 4), 1);
  assert.equal(moveActive(3, 1, 4), 0);
  assert.equal(moveActive(0, -1, 4), 3);
  assert.equal(moveActive(1, -1, 4), 0);
});

test("moveActive：空列表返回 0 而不是崩", () => {
  assert.equal(moveActive(0, 1, 0), 0);
  assert.equal(moveActive(5, -1, 0), 0);
});
