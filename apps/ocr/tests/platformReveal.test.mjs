// 阶段 346 · P2-1：结果行「显示输出文件」在 Windows 上仍写死访达术语。
//
// 判据（静态，零依赖）：
//   ① 英文/中文字典各备 Mac 与 Windows 两套文案；
//   ② i18n 运行时按 UA 平台解析 revealOut；
//   ③ index.html 仍用 data-i18n="revealOut"，由运行时决定文案；
//   ④ 旧写死的 revealOut 键已移除，避免两处真相。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

const i18n = read("ui/i18n.js");
const html = read("ui/index.html");

test("字典备齐 Mac / Windows 两套显示文案", () => {
  assert.match(i18n, /revealOutMac:\s*'Show in Finder'/);
  assert.match(i18n, /revealOutWin:\s*'Show in File Explorer'/);
  assert.match(i18n, /revealOutMac:\s*'在访达中显示'/);
  assert.match(i18n, /revealOutWin:\s*'在文件资源管理器中显示'/);
});

test("运行时按 UA 判断平台并解析 revealOut", () => {
  assert.match(i18n, /\/Mac\/i\.test\(navigator\.userAgent\)/, "缺 Mac UA 判断");
  assert.match(
    i18n,
    /revealOut[\s\S]{0,120}revealOutMac[\s\S]{0,120}revealOutWin|revealOutWin[\s\S]{0,120}revealOutMac/,
    "缺 revealOut 的平台分叉",
  );
});

test("页面入口保留 data-i18n=revealOut，旧写死键已删除", () => {
  assert.match(html, /data-i18n="revealOut"/);
  assert.doesNotMatch(i18n, /\brevealOut:\s*'/, "旧 revealOut 键应移除");
});