// Journal 的保险箱错误 → 双语文案映射。
//
// 这条最关键的地方在于：它翻译的是**解锁界面**的报错。解锁失败是用户唯一
// 无法绕过的一屏 —— 那里显示英文，等于中文用户在最需要看懂的时刻看不懂。
//
// 与 PDF 同构（键值字典 + lookup），所以除了行为判据，还要验「键真的在字典里」：
// 键名写错一半时，界面显示的是 `vault.incorrectPassword` 这串原文。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { localizeVaultError } from "../src/services/errorText.ts";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");

/** 假的 t()：原样返回 `«key»`，用来断言选中的是哪个键。 */
const keyOf = (key) => `«${key}»`;

test("精确匹配：Rust 原文 → i18n 键", () => {
  assert.equal(localizeVaultError("Incorrect password", keyOf), "«vault.incorrectPassword»");
  assert.equal(localizeVaultError("Vault already exists", keyOf), "«vault.alreadyExists»");
});

test("归一化匹配：大小写与句末标点不影响", () => {
  assert.equal(
    localizeVaultError("incorrect password.", keyOf),
    "«vault.incorrectPassword»",
  );
});

test("两条不同的恢复信封错误指向同一个键（Rust 侧本来就写了两份）", () => {
  assert.equal(
    localizeVaultError("Recovery envelope is corrupted", keyOf),
    "«vault.recoveryCorrupted»",
  );
  assert.equal(
    localizeVaultError("Recovery data is corrupted", keyOf),
    "«vault.recoveryCorrupted»",
  );
});

test("未知错误原样显示，不隐藏底层真实原因", () => {
  const raw = "IO error: Permission denied (os error 13)";
  assert.equal(localizeVaultError(raw, keyOf), raw);
});

test("i18n 缺键时回退原文，而不是把键名露给用户", () => {
  const missingKey = (key) => key;
  assert.equal(localizeVaultError("Incorrect password", missingKey), "Incorrect password");
});

test("空串不炸", () => {
  assert.equal(localizeVaultError("", keyOf), "");
});

test("映射表里每个键都在 en.ts 与 zh.ts 的 vault 块里", () => {
  const en = readFileSync(join(APP, "src/i18n/en.ts"), "utf8");
  const zh = readFileSync(join(APP, "src/i18n/zh.ts"), "utf8");
  const src = readFileSync(join(APP, "src/services/errorText.ts"), "utf8");
  const keys = new Set([...src.matchAll(/'(vault\.[A-Za-z0-9_]+)'/g)].map((m) => m[1]));
  assert.ok(keys.size >= 15, `只抓到 ${keys.size} 个键，正则或文件结构变了`);

  /** 从字典里取 vault 块，再找叶子键名。 */
  const leavesOf = (text) => {
    const start = text.search(/^\s*vault:\s*\{/m);
    assert.notEqual(start, -1, "字典里找不到 vault: { 块");
    const braceAt = text.indexOf("{", start);
    let depth = 0;
    let end = braceAt;
    for (let i = braceAt; i < text.length; i += 1) {
      if (text[i] === "{") depth += 1;
      else if (text[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    const body = text.slice(braceAt + 1, end);
    return new Set([...body.matchAll(/^\s{0,8}([A-Za-z][A-Za-z0-9_]*)\s*:/gm)].map((m) => m[1]));
  };

  const enLeaves = leavesOf(en);
  const zhLeaves = leavesOf(zh);
  for (const key of keys) {
    const leaf = key.split(".")[1];
    assert.ok(enLeaves.has(leaf), `${key} 在 en.ts 的 vault 块里不存在`);
    assert.ok(zhLeaves.has(leaf), `${key} 在 zh.ts 的 vault 块里不存在`);
  }
});
