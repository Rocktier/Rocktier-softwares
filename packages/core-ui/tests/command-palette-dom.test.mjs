// 原生 JS 版命令面板的纯逻辑（OCR / Pic2Webp 用的那份母本）。
//
// 这两个函数在三个地方各有一份实现：TS 版（React/Svelte 用）、JS 版（本文件测的）、
// 以及两款原生前端的副本。副本由 `core-ui-contract` 判据 5 的 md5 兜住，
// 但 **TS 与 JS 的算法本身** 只能靠同一组用例分别跑一遍来对齐 —— 所以这里
// 刻意用与 tests/command-palette.test.ts 相同的用例集：两条实现给出不同答案，
// 两个套件必有一个红。
import { test } from "node:test";
import assert from "node:assert/strict";

import "../src/command-palette-dom.js";

const { filterCommands, moveActive, COMMAND_PALETTE_CSS } = globalThis.FamilyCommandPalette;

const COMMANDS = [
  { id: "open", title: "打开", group: "文件", keywords: ["open", "file"] },
  { id: "save", title: "保存", hint: "⌘S", group: "文件", keywords: ["save"] },
  { id: "theme", title: "切换主题", group: "视图", keywords: ["theme", "dark"] },
  { id: "recent", title: "最近：notes.md", group: "最近打开", keywords: ["notes.md"] },
];

const ids = (list) => list.map((c) => c.id);

test("空查询返回全部并保持原顺序", () => {
  assert.deepEqual(ids(filterCommands(COMMANDS, "")), ["open", "save", "theme", "recent"]);
  assert.deepEqual(ids(filterCommands(COMMANDS, "   ")), ["open", "save", "theme", "recent"]);
});

test("多词按 AND", () => {
  assert.deepEqual(ids(filterCommands(COMMANDS, "theme dark")), ["theme"]);
  assert.deepEqual(ids(filterCommands(COMMANDS, "theme save")), []);
});

test("标题、快捷键、分组、别名都在命中面里", () => {
  assert.deepEqual(ids(filterCommands(COMMANDS, "保存")), ["save"]);
  assert.deepEqual(ids(filterCommands(COMMANDS, "⌘S")), ["save"]);
  assert.deepEqual(ids(filterCommands(COMMANDS, "视图")), ["theme"]);
  assert.deepEqual(ids(filterCommands(COMMANDS, "notes.md")), ["recent"]);
});

test("大小写与前后空白不影响", () => {
  assert.deepEqual(ids(filterCommands(COMMANDS, "  THEME  ")), ["theme"]);
});

test("导航两端循环，空列表返回 0", () => {
  assert.equal(moveActive(0, -1, 4), 3);
  assert.equal(moveActive(3, 1, 4), 0);
  assert.equal(moveActive(1, 1, 4), 2);
  assert.equal(moveActive(0, 1, 0), 0);
});

test("样式只用母版令牌，不写字面色值", () => {
  // contrast 闸门扫不到运行时注入的 CSS —— 这一条是它唯一的替代品。
  const literal = COMMAND_PALETTE_CSS.match(/(?<!var\()#[0-9a-fA-F]{3,8}\b/g) || [];
  assert.deepEqual(literal, [], `面板样式里出现了字面色值：${literal.join(", ")}`);
  assert.match(COMMAND_PALETTE_CSS, /var\(--bg-secondary\)/);
});

test("选中态必须有两个通道（深色档阴影为 none，只靠底色看不出来）", () => {
  const selected = COMMAND_PALETTE_CSS.slice(
    COMMAND_PALETTE_CSS.indexOf('.cmdk-item[aria-selected="true"]'),
  );
  const block = selected.slice(0, selected.indexOf("}"));
  assert.match(block, /background:/);
  assert.match(block, /box-shadow:/);
});
