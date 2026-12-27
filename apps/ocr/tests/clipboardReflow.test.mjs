// Batch A1：OCR 剪贴板截图粘贴秒识 + 智能段落合并（去硬换行）单测与接线断言。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const require = createRequire(import.meta.url);
const { reflowOcrText } = require(join(APP, "ui/reflow.js"));
const read = (p) => readFileSync(join(APP, p), "utf8").replace(/\r\n/g, "\n");

test("reflowOcrText：中文扫描断行直接拼接，保留空行分段", () => {
  const raw = "这是一段被扫描件\n强行截断的中文\n句子。\n\n第二段应该\n独立成段。";
  assert.equal(reflowOcrText(raw), "这是一段被扫描件强行截断的中文句子。\n\n第二段应该独立成段。");
});

test("reflowOcrText：英文断行补空格，跨行连字符断词去连字符拼接", () => {
  const raw = "The quick brown fox\njumps over the communi-\ncation tower.\n\nNext paragraph here.";
  assert.equal(
    reflowOcrText(raw),
    "The quick brown fox jumps over the communication tower.\n\nNext paragraph here.",
  );
});

test("reflowOcrText：保留列表项与分页标记", () => {
  const raw = "=== Page 1 ===\n- Item one\ncontinues here\n- Item two\n1. First step\n2. Second step";
  assert.equal(
    reflowOcrText(raw),
    "=== Page 1 ===\n\n- Item one continues here\n- Item two\n1. First step\n2. Second step",
  );
});

test("OCR 剪贴板粘贴与合并断行在前端、Rust、i18n 全链路在位", () => {
  const html = read("ui/index.html");
  const app = read("ui/app.js");
  const i18n = read("ui/i18n.js");
  const rs = read("src-tauri/src/commands.rs");
  const main = read("src-tauri/src/main.rs");

  assert.match(html, /<script src="reflow\.js"><\/script>/);
  assert.match(html, /id="reflow-lines"/);
  assert.match(app, /window\.addEventListener\("paste"/);
  assert.match(app, /invoke\("ocr_stage_clipboard_image"/);
  assert.match(app, /window\.reflowOcrText/);
  assert.match(rs, /pub fn ocr_stage_clipboard_image\(/);
  assert.match(rs, /override_text:\s*Option<String>/);
  assert.match(main, /commands::ocr_stage_clipboard_image,/);

  const en = i18n.slice(i18n.indexOf("  en: {"), i18n.indexOf("  zh: {"));
  const zh = i18n.slice(i18n.indexOf("  zh: {"));
  for (const k of ["pasteHint", "pasteRecognising", "pasteNoImage", "reflowLines", "reflowTitle"]) {
    assert.ok(en.includes(`${k}:`), `en 缺 ${k}`);
    assert.ok(zh.includes(`${k}:`), `zh 缺 ${k}`);
  }
});
