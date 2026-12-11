// 阶段 346 · 子包四：OCR 空态「Try a sample」全链路契约。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("空态按钮与 i18n 键在位", () => {
  const html = read("ui/index.html");
  assert.match(html, /id="try-sample"/);
  assert.match(html, /data-i18n="trySample"/);
  const i18n = read("ui/i18n.js");
  assert.match(i18n, /trySample:\s*'Try a sample'/);
  assert.match(i18n, /trySample:\s*'用示例试一试'/);
});

test("前端调用 sample_image 并走正常装载路径", () => {
  const js = read("ui/app.js");
  assert.match(js, /invoke\("sample_image"\)/);
  assert.match(js, /setPath\(p\)/);
});

test("后端命令内嵌示例图并注册", () => {
  const rs = read("src-tauri/src/commands.rs");
  assert.match(rs, /pub fn sample_image\(app: tauri::AppHandle\)/);
  assert.match(rs, /include_bytes!\("\.\.\/\.\.\/ui\/sample-ocr\.png"\)/);
  const main = read("src-tauri/src/main.rs");
  assert.match(main, /commands::sample_image,/);
});