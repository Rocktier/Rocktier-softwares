// 阶段 346 · P2-3：640×480 最小窗下预览首段被 48px 上内边距推到首屏之外。
//
// 判据：窄高窗口（max-height: 560px）里把 .md-viewer 的上内边距收到 ≤24px，
// 让正文首段自然露出；高窗口维持既有 48px 版式。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(join(here, "..", "src", "styles", "markdown.css"), "utf8");

test("窄高窗口把 md-viewer 上内边距收到 24px 以内", () => {
  const block = CSS.match(/@media \(max-height:\s*(\d+)px\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(block, "缺 max-height 媒体查询");
  assert.ok(Number(block[1]) >= 480 && Number(block[1]) <= 600, `阈值 ${block[1]} 不合理`);
  const pad = block[2].match(/\.md-viewer\s*\{[^}]*padding-top:\s*(\d+)px/);
  assert.ok(pad, "媒体查询内缺 .md-viewer padding-top");
  assert.ok(Number(pad[1]) <= 24, `padding-top ${pad[1]}px 仍会挡住首段`);
});