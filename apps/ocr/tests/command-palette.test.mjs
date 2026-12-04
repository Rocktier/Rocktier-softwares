// OCR 的命令面板：过滤/导航逻辑 + 接线。
//
// OCR 的前端没有构建步骤（`frontendDist: "../ui"` 直发静态目录），跑不了 vitest，
// 所以这里用 node 自带的 test runner。面板渲染器是
// `packages/core-ui/src/command-palette-dom.js` 的逐字副本（契约闸门判据 5 守一致），
// 它把 API 挂到 globalThis 上，import 一次就能拿到。
//
// 为什么还要测接线：面板「渲染得出来」和「真的能开」是两件事。脚本顺序错了、
// 语言切了标题不跟着变，都是打开应用就静默失效、单测全绿的那种问题。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import "../ui/core-command-palette.js";

const here = dirname(fileURLToPath(import.meta.url));
const UI = join(here, "..", "ui");
const { filterCommands, moveActive } = globalThis.FamilyCommandPalette;

/** 一份最小的命令集，形状与 app.js 里的一致。 */
const COMMANDS = [
  { id: "open", title: "选择文件", group: "文件", keywords: ["open", "pdf"] },
  { id: "go", title: "开始识别", hint: "⌘R", group: "文件", keywords: ["recognise", "ocr"] },
  { id: "export-docx", title: "导出 Word", group: "文件", keywords: ["export", "word"] },
  { id: "theme", title: "主题", group: "查看", keywords: ["theme", "dark"] },
];

const ids = (list) => list.map((c) => c.id);

test("空查询返回全部，且保持原顺序", () => {
  assert.deepEqual(ids(filterCommands(COMMANDS, "")), ["open", "go", "export-docx", "theme"]);
  assert.deepEqual(ids(filterCommands(COMMANDS, "   ")), ["open", "go", "export-docx", "theme"]);
});

test("中文标题可直接搜", () => {
  assert.deepEqual(ids(filterCommands(COMMANDS, "识别")), ["go"]);
});

test("英文别名也能搜到中文界面里的命令", () => {
  assert.deepEqual(ids(filterCommands(COMMANDS, "export")), ["export-docx"]);
});

test("多词按 AND：两个词都要命中同一条", () => {
  assert.deepEqual(ids(filterCommands(COMMANDS, "导出 word")), ["export-docx"]);
  assert.deepEqual(ids(filterCommands(COMMANDS, "导出 theme")), []);
});

test("分组名参与匹配（搜「查看」能搜到该组）", () => {
  assert.deepEqual(ids(filterCommands(COMMANDS, "查看")), ["theme"]);
});

test("大小写不敏感", () => {
  assert.deepEqual(ids(filterCommands(COMMANDS, "OCR")), ["go"]);
});

test("导航两端循环", () => {
  assert.equal(moveActive(0, -1, 4), 3);
  assert.equal(moveActive(3, 1, 4), 0);
  assert.equal(moveActive(1, 1, 4), 2);
});

test("空列表时导航返回 0 而不是 NaN（过滤到空是常态）", () => {
  assert.equal(moveActive(0, 1, 0), 0);
  assert.equal(moveActive(3, -1, 0), 0);
});

test("index.html 在 app.js 之前加载面板渲染器", () => {
  // app.js 顶层就要用 window.FamilyCommandPalette，顺序反了整块面板静默消失。
  const html = readFileSync(join(UI, "index.html"), "utf8");
  const at = (file) => html.indexOf(`src="${file}"`);
  assert.notEqual(at("core-command-palette.js"), -1, "index.html 没有引入 core-command-palette.js");
  assert.ok(
    at("core-command-palette.js") < at("app.js"),
    "core-command-palette.js 必须在 app.js 之前加载",
  );
});

test("app.js 真的挂了面板，并复用了菜单那一批动作", () => {
  const src = readFileSync(join(UI, "app.js"), "utf8");
  assert.match(src, /FamilyCommandPalette\.mountCommandPalette/, "没有挂载调用");
  // ⌘K 与截图夹具由渲染器负责；app.js 这边只出命令清单。
  assert.match(src, /labels:\s*function/, "没传 labels —— 面板占位符会是 undefined");
  // 导出必须走 element.click()（与按钮、菜单同一条链），而不是复制一份导出实现。
  assert.match(src, /exportIfReady\("docx"\)/, "导出 Word 没有复用统一入口");
});

test("面板用到的文案键在中英两份字典里都齐", () => {
  const i18n = readFileSync(join(UI, "i18n.js"), "utf8");
  const src = readFileSync(join(UI, "app.js"), "utf8");
  const used = new Set([...src.matchAll(/t\(["'](cmdk\.[A-Za-z0-9_.]+)["']\)/g)].map((m) => m[1]));
  assert.ok(used.size >= 5, `只抓到 ${used.size} 个 cmdk 键，正则或调用点变了`);

  /* 字典是 `cmdk: { … }` 块，en / zh 各一份。只在这个块里找叶子键 ——
     全文件搜 `license:` 会撞上同名的 license 块（4 次），判据就废了。 */
  const blocks = [];
  const re = /^\s{0,4}cmdk:\s*\{/gm;
  let m;
  while ((m = re.exec(i18n))) {
    const braceAt = i18n.indexOf("{", m.index);
    let depth = 0;
    let end = braceAt;
    for (let i = braceAt; i < i18n.length; i += 1) {
      if (i18n[i] === "{") depth += 1;
      else if (i18n[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    blocks.push(i18n.slice(braceAt + 1, end));
  }
  assert.equal(blocks.length, 2, `应找到 en / zh 两份 cmdk 块，实际 ${blocks.length}`);

  for (const key of used) {
    const leaf = key.split(".")[1];
    for (const [i, body] of blocks.entries()) {
      assert.match(
        body,
        new RegExp(`^\\s*${leaf}\\s*:`, "m"),
        `cmdk.${leaf} 在第 ${i + 1} 份 cmdk 块里缺失（面板会显示原文键名）`,
      );
    }
  }
});
