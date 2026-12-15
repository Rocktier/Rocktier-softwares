// 预览阅读栏宽度契约（零依赖、静态）：2026-12-15 实机反馈 Markdown/Write
// 预览正文过窄（65ch 在 1920 宽窗正文仅 ~494–542px），且固定上限不随窗口
// 最大化变宽；分屏放宽到 920px，仅预览/Write 全视图改用 clamp 随窗口伸缩。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

test("Markdown 分屏放宽、仅预览随窗口伸缩", () => {
  const md = read("markdown/src/styles/markdown.css");
  const app = read("markdown/src/styles/app.css");
  assert.match(md, /\.md-viewer\s*\{[^}]*max-width:\s*920px/);
  assert.match(app, /\.view-preview \.md-viewer\s*\{[^}]*max-width:\s*clamp\(700px,\s*74%,\s*1400px\)/);
});

test("Write 编辑/富文本/预览阅读栏统一随窗口伸缩", () => {
  const md = read("write/src/styles/markdown.css");
  const app = read("write/src/styles/app.css");
  assert.match(md, /\.md-viewer\s*\{[^}]*max-width:\s*920px/);
  assert.match(app, /\.preview-scroll \.md-viewer\s*\{[^}]*max-width:\s*clamp\(680px,\s*68%,\s*1320px\)/);
  assert.match(app, /\.editor-scroll > \.cm-root\s*\{[^}]*max-width:\s*clamp\(680px,\s*68%,\s*1320px\)/);
  assert.match(app, /\.rich-editor\s*\{[^}]*max-width:\s*clamp\(680px,\s*68%,\s*1320px\)/);
});
