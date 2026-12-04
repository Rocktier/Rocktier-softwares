// Compressor 的 Rust 错误 → 中英成对文案映射。
//
// 与 PDF / Journal 的差异：这一款没有键值字典（`t(zh, en)` 直接收两串），
// 所以映射表里存的是**成对文案**而不是 i18n 键 —— 于是「键是否存在」这条
// 检查换成了「两种语言真的不一样」：成对结构最容易出的错是把 en 复制成 zh，
// 编译通过、英文界面正常、中文界面照旧英文，没人发现。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { localizeError } from "../src/services/errorText.ts";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const SRC = readFileSync(join(APP, "src/services/errorText.ts"), "utf8");

test("已收录的 Rust 原文按当前语言出文案", () => {
  assert.equal(localizeError("Failed to query profiles", true), "读取预设配置失败。");
  assert.equal(localizeError("Failed to query profiles", false), "Could not read the profiles.");
});

test("归一化匹配：大小写 / 标点 / 多余空白都吃得下", () => {
  assert.equal(localizeError("failed to query profiles.", true), "读取预设配置失败。");
  assert.equal(localizeError("  Failed  to query profiles  ", true), "读取预设配置失败。");
});

test("许可错误码翻成人话，而不是留一串大写英文", () => {
  assert.match(localizeError("LICENSE_EXPIRED", true), /许可/);
  assert.match(localizeError("LICENSE_EXPIRED", false), /license/i);
  assert.match(localizeError("LICENSE_WRONG_PRODUCT", true), /其他产品/);
});

test("未知错误原样显示，不吞成「操作失败」", () => {
  const raw = "os error 2: No such file or directory";
  assert.equal(localizeError(raw, true), raw);
  assert.equal(localizeError(raw, false), raw);
});

test("空串不炸", () => {
  assert.equal(localizeError("", true), "");
});

test("成对文案里两门语言必须不同（复制粘贴是这一形态的头号事故）", () => {
  // 从源码里抓出所有成对文案：形如  "原文": [\n "中文",\n "English",\n ],
  const pairs = [...SRC.matchAll(/"((?:[^"\\]|\\.)*)"\s*:\s*\[\s*\n\s*"((?:[^"\\]|\\.)*)",\s*\n\s*"((?:[^"\\]|\\.)*)",/g)];
  assert.ok(pairs.length >= 2, `只抓到 ${pairs.length} 组成对文案，正则或文件结构变了`);
  for (const [, raw, zh, en] of pairs) {
    assert.notEqual(zh, en, `「${raw}」的中英文案完全相同 —— 有一边是复制出来的`);
    // 中文那一条要真有汉字，否则用户看到的是英文（Compressor 10-07 踩过整整一周）
    assert.match(zh, /[\u4e00-\u9fff]/, `「${raw}」的 zh 侧没有汉字`);
    assert.match(en, /[A-Za-z]{3,}/, `「${raw}」的 en 侧没有英文`);
  }
});
