// 预览阅读栏宽度契约（零依赖、静态）：2026-12-15 实机反馈 Markdown/Write
// 预览正文过窄（65ch 在 1920 宽窗正文仅 ~494–542px），统一放宽。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

test("Markdown 分屏与仅预览阅读栏已放宽", () => {
  const md = read("markdown/src/styles/markdown.css");
  const app = read("markdown/src/styles/app.css");
  assert.match(md, /\.md-viewer\s*\{[^}]*max-width:\s*920px/);
  assert.match(app, /\.view-preview \.md-viewer\s*\{[^}]*max-width:\s*1120px/);
});

test("Write 预览阅读栏已放宽", () => {
  const md = read("write/src/styles/markdown.css");
  const app = read("write/src/styles/app.css");
  assert.match(md, /\.md-viewer\s*\{[^}]*max-width:\s*920px/);
  assert.match(app, /\.preview-scroll \.md-viewer\s*\{[^}]*max-width:\s*920px/);
});
