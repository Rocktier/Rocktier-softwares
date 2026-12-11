// 阶段 346 · 子包四：Pic2WebP 空态「Try a sample」全链路契约。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("首帧空态与重渲染模板都带示例按钮", () => {
  const html = read("src/index.html");
  assert.match(html, /id="try-sample"/);
  const js = read("src/app.js");
  assert.match(js, /id="try-sample"/);
  assert.match(js, /empty-sample/);
});

test("中英词条齐全", () => {
  const i18n = read("src/i18n.js");
  assert.match(i18n, /"empty-sample": "Try a sample"/);
  assert.match(i18n, /"empty-sample": "用示例试一试"/);
});

test("点击走 sample_image 并复用 addFiles", () => {
  const js = read("src/app.js");
  assert.match(js, /closest\("#try-sample"\)/);
  assert.match(js, /invoke\("sample_image"\)/);
  assert.match(js, /addFiles\(\[p\]\)/);
});

test("后端命令内嵌示例图并注册", () => {
  const rs = read("src-tauri/src/lib.rs");
  assert.match(rs, /fn sample_image\(app: tauri::AppHandle\)/);
  assert.match(rs, /include_bytes!\("\.\.\/\.\.\/src\/sample-image\.png"\)/);
  assert.match(rs, /invoke_handler\(tauri::generate_handler!\[[\s\S]*?\bsample_image\b/);
});