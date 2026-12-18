// UI 减法清单 2026-12-18 · P0-a：界面不得渲染完整绝对路径。
// 判据按「变量是否直接进 DOM/日志」做静态断言，不模拟浏览器。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

const js = read("ui/app.js");

test("baseName / parentName 辅助函数在位", () => {
  assert.match(js, /function baseName\(p\)/);
  assert.match(js, /function parentName\(p\)/);
});

test("文件 chip 只显父目录名，完整路径仅进 title", () => {
  assert.match(js, /el\("path"\)\.textContent = parentName\(p\)/);
  assert.match(js, /el\("path"\)\.title = p;/);
  assert.doesNotMatch(js, /el\("path"\)\.textContent = p;/);
});

test("结果文件与导出路径不把完整路径塞进 title 或文本", () => {
  assert.doesNotMatch(js, /el\("result-file"\)\.title = inputPath/);
  assert.doesNotMatch(js, /out\.textContent = outPath;/);
  assert.doesNotMatch(js, /out\.title = outPath;/);
  assert.match(js, /out\.textContent = baseName\(outPath\)/);
});

test("日志只记文件名，不打印完整路径", () => {
  assert.doesNotMatch(js, /t\('startLog'\) \+ inputPath\)/);
  assert.doesNotMatch(js, /t\('finished'\) \+ out\)/);
  assert.match(js, /t\('startLog'\) \+ baseName\(inputPath\)/);
  assert.match(js, /t\('finished'\) \+ baseName\(out\)/);
});
