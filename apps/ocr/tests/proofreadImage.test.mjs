// 图文校对左侧原图的加载契约（零依赖、静态）。
//
// 1.0.6 的问题：校对左侧永远是 `?` 破图。根因是前端用了 `convertFileSrc`
// 而 OCR 没启用 `assetProtocol`，正式包加载不出地址。Rust 侧单测本机不能跑，
// 这里把「原图必须经后端转 data URL」和「失败不能只剩破图」两条锁在源码层。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (rel) => readFileSync(join(APP, rel), "utf8");

test("校对原图走 ocr_source_image，不再用 convertFileSrc", () => {
  const app = read("ui/app.js");
  assert.match(app, /invoke\("ocr_source_image", \{ input: inputPath \}\)/);
  assert.doesNotMatch(app, /convertFileSrc/);
});

test("原图读取失败时清掉破图地址并显示原因", () => {
  const app = read("ui/app.js");
  assert.match(app, /removeAttribute\("src"\)/);
  assert.match(app, /errMsg\(err\)/);
});

test("后端命令存在并注册，返回 data URL", () => {
  const cmd = read("src-tauri/src/commands.rs");
  assert.match(cmd, /pub async fn ocr_source_image\(input: String\)/);
  assert.match(cmd, /data:\{mime\};base64,\{b64\}/);
  const main = read("src-tauri/src/main.rs");
  assert.match(main, /commands::ocr_source_image/);
});

test("校对行数文案是「N 行」而不是「N 行数」", () => {
  const app = read("ui/app.js");
  assert.match(app, /`\$\{proofLines\.length\} \$\{t\("proofreadLines"\)\}`/);
  const zh = read("ui/i18n.js");
  assert.match(zh, /proofreadLines: '行',/);
});
