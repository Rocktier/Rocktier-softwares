// 阶段 350 · P1：Before/After 对比的两侧都必须经 Rust 缩略图（data URL）。
// 裸盘符路径喂 WebView2 的 <img src> 不会加载，左侧 Before 会全黑（阶段 347 实测）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const src = readFileSync(join(APP, "src/App.tsx"), "utf8");

test("Before 侧经 generate_thumbnail 转 data URL，而非裸路径直喂 <img>", () => {
  assert.doesNotMatch(src, /src=\{compareSrc\}/, "Before 不能直接使用 compareSrc 裸路径");
  assert.match(src, /generate_thumbnail["'],\s*\{\s*path:\s*compareSrc/, "必须为 compareSrc 调 generate_thumbnail");
});

test("Before/After 标签与对比按钮标题走 t()", () => {
  assert.match(src, /\{t\("之前", "Before"\)\}/);
  assert.match(src, /\{t\("之后", "After"\)\}/);
  assert.doesNotMatch(src, />Before</);
  assert.doesNotMatch(src, />After</);
});
