// PDF 的 Rust 错误 → 中英双语文案映射。
//
// 为什么这条值得测：`commands.rs` 把错误拍平成英文字符串返回，前端这一层是
// 唯一的中文化机会。映射漏一条，中文用户那一屏就是英文；映射**多**一条
// （把不该翻的翻了），签名流会断 —— `CERT_EXPIRED_CONFIRM|…` 是给界面解析的
// 数据，不是文案。
//
// 直接跑 TS：Node 22.18+ 默认剥类型，这个模块没有任何 import，
// 不需要 vite / vitest / node_modules 就能测。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { localizeError } from "../src/services/errorText.ts";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");

/** 假的 t()：原样返回 `«key»`，用于断言「选的是哪个键」。 */
const keyOf = (key) => `«${key}»`;

test("精确匹配：Rust 原文 → i18n 键", () => {
  assert.equal(localizeError("This PDF has no pages.", keyOf), "«error.noPages»");
  assert.equal(localizeError("Cannot delete every page", keyOf), "«error.cannotDeleteAll»");
});

test("归一化匹配：大小写与标点不影响结果", () => {
  // 同一个意思在 Rust 里写了两遍（大小写不同），EXACT 只收了一种，
  // 另一种必须靠 normalize 兜住 —— 这是这条判据的全部意义。
  const a = localizeError("no pages selected", keyOf);
  const b = localizeError("No pages selected", keyOf);
  assert.equal(a, b);
  assert.equal(a, "«error.noPagesSelected»");
});

test("签名错误按前缀匹配，细节跟在冒号后也认", () => {
  assert.equal(
    localizeError("SIGNED_READ_ONLY: this file has a signature", keyOf),
    "«error.signedReadOnly»",
  );
  assert.equal(
    localizeError("SIGN_ENGINE_ERROR: exit 2", keyOf),
    "«error.signEngineError»",
  );
});

test("CERT_EXPIRED_CONFIRM 不做映射 —— 那是给界面解析的数据", () => {
  const raw = "CERT_EXPIRED_CONFIRM|abc123|2026-01-01T00:00:00Z";
  // 反过来就断了：SignTabSign 靠这段原始串找出该确认哪张证书。
  assert.equal(localizeError(raw, keyOf), raw);
});

test("许可错误码原样透传（有专门的展示路径）", () => {
  assert.equal(localizeError("LICENSE_EXPIRED", keyOf), "LICENSE_EXPIRED");
  assert.equal(localizeError("LICENSE_WRONG_PRODUCT", keyOf), "LICENSE_WRONG_PRODUCT");
});

test("未知错误原样显示，不吞成「操作失败」", () => {
  const raw = "qpdf: something went sideways";
  assert.equal(localizeError(raw, keyOf), raw);
});

test("i18n 缺键时回退原文，而不是把键名露给用户", () => {
  // 真实的 t() 缺键会返回键名本身，这里模拟那种 t。
  const missingKey = (key) => key;
  assert.equal(localizeError("This PDF has no pages.", missingKey), "This PDF has no pages.");
});

test("空串不炸", () => {
  assert.equal(localizeError("", keyOf), "");
});

test("压平：NOTHING_TO_FLATTEN 按前缀匹配，细节跟在冒号后也认", () => {
  assert.equal(
    localizeError("NOTHING_TO_FLATTEN: this document has no form fields", keyOf),
    "«error.nothingToFlatten»",
  );
});

test("压平结果提示用的 flatten.* 键在中英两侧都在，占位符一致", () => {
  // 账面文案是这条功能的脸：漏一个键，界面就露出 `flatten.linksKept` 这种键名。
  const leaves = ["done", "linksKept", "contentsLost", "signatureNote"];
  const blocks = {};
  for (const lang of ["en", "zh"]) {
    const text = readFileSync(join(APP, `src/i18n/${lang}.ts`), "utf8");
    const at = text.indexOf("flatten: {");
    assert.notStrictEqual(at, -1, `${lang}.ts 里没有 flatten 组`);
    const block = text.slice(at, text.indexOf("},", at));
    for (const leaf of leaves) {
      assert.ok(new RegExp(`^\\s*${leaf}\\s*:`, "m").test(block), `${lang}: flatten.${leaf} 缺失`);
    }
    blocks[lang] = block;
  }
  const vars = (block) => [...block.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
  assert.equal(vars(blocks.zh), vars(blocks.en), "中英占位符不一致");
});

test("映射表里每个键都真的在 en.ts / zh.ts 里", () => {
  // 只测「选对了键」不够：键名写对一半（typo）时界面显示的是 `error.noPage`。
  const en = readFileSync(join(APP, "src/i18n/en.ts"), "utf8");
  const zh = readFileSync(join(APP, "src/i18n/zh.ts"), "utf8");
  const src = readFileSync(join(APP, "src/services/errorText.ts"), "utf8");
  const keys = new Set([...src.matchAll(/'(error\.[A-Za-z0-9_]+)'/g)].map((m) => m[1]));
  assert.ok(keys.size >= 8, `只抓到 ${keys.size} 个键，正则或文件结构变了`);
  for (const key of keys) {
    const leaf = key.split(".")[1];
    const has = (text) => new RegExp(`^\\s*${leaf}\\s*:`, "m").test(text);
    assert.ok(has(en), `${key} 在 en.ts 里不存在`);
    assert.ok(has(zh), `${key} 在 zh.ts 里不存在`);
  }
});
