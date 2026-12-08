// 最小窗与格式回落的界面契约（零依赖、静态）。
//
// 1.10.8 在 820×600 下顶栏标题压到 AVIF 胶囊上、底栏状态与耗时贴连；先选
// 「无损」再切 AVIF 时静默跳档。这些都不是构建错误，只在真机上以视觉缺陷
// 出现，所以把约束锁在源码层：窗口下限、三组不互相挤压、回落必须提示。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

test("minWidth 不低于 960，默认宽度不小于下限", () => {
  const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
  const win = conf.app.windows[0];
  assert.ok(win.width >= 960, `width ${win.width} < 960`);
  assert.ok(win.minWidth >= 960, `minWidth ${win.minWidth} < 960`);
});

test("顶栏左右两组不收缩，中间标题只截断且留间隙", () => {
  const css = read("src/styles/macos.css");
  assert.match(css, /\.tb-left, \.tb-right \{[^}]*flex: none;/s);
  assert.match(css, /\.tb-center \{[^}]*padding: 0 8px;/s);
  assert.match(css, /\.tb-center h1 \{[^}]*text-overflow: ellipsis;/s);
});

test("底栏状态文本可截断，耗时保持间距", () => {
  const css = read("src/styles/macos.css");
  assert.match(css, /#status-text \{[^}]*flex: 1 1 auto;[^}]*min-width: 0;/s);
  assert.match(css, /#status-meta \{[^}]*flex: none;[^}]*padding-left: 10px;/s);
});

test("AVIF 无损回落必须给出可读提示", () => {
  const app = read("src/app.js");
  assert.match(app, /showFormatNotice\(t\("avifLosslessNotice"\)\)/);
  const html = read("src/index.html");
  assert.match(html, /id="format-notice"[^>]*role="status"/);
  const i18n = read("src/i18n.js");
  assert.match(i18n, /"avifLosslessNotice": "AVIF has no lossless mode/);
  assert.match(i18n, /"avifLosslessNotice": "AVIF 不支持无损/);
});
