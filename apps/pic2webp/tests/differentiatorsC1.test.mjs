import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("C1: 响应式多宽、复制 picture HTML 与粘贴截图链路齐全", () => {
  const html = read("src/index.html");
  const app = read("src/app.js");
  const rust = read("src-tauri/src/lib.rs");
  const i18n = read("src/i18n.js");
  assert.match(html, /id="chk-responsive"/);
  assert.match(html, /id="copy-picture-btn"/);
  assert.match(app, /responsive:\s*chkResponsive\?\.checked/);
  assert.match(app, /stage_clipboard_image/);
  assert.match(app, /pictureHtmlFor\(f\)/);
  assert.match(app, /copy-picture-done/);
  assert.match(app, /window\.addEventListener\("paste"/);
  assert.match(rust, /pub responsive: bool/);
  assert.match(rust, /fn write_responsive_variants/);
  assert.match(rust, /\[800u32, 1200u32\]/);
  assert.match(rust, /fn stage_clipboard_image/);
  assert.match(rust, /responsive: true|write_responsive_variants\(&img/);
  assert.match(i18n, /"responsive": "Responsive 800w \+ 1200w"/);
  assert.match(i18n, /"copy-picture":/);
  assert.match(i18n, /"copy-picture-done":/);
});
