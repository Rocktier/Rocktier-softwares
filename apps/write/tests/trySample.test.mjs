import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../src/assets/try-sample.md", import.meta.url), "utf8");
const types = readFileSync(new URL("../src/types/index.ts", import.meta.url), "utf8");
const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const en = readFileSync(new URL("../src/i18n/en.ts", import.meta.url), "utf8");
const zh = readFileSync(new URL("../src/i18n/zh.ts", import.meta.url), "utf8");

test("C4-b: Write Try Sample is a multi-chapter sample and only shows on empty docs", () => {
  assert.match(types, /export const TRY_SAMPLE_DOCUMENT/);
  const headings = src.match(/# 第[一二三四五]章/g) || [];
  assert.ok(headings.length >= 3, "sample should have multiple chapters");
  assert.match(src, /## 本章目标/);
  assert.match(app, /doLoadSample/);
  assert.match(app, /activeDoc\.content\.trim\(\) === ""/);
  assert.match(app, /setWordGoal\(600\)/);
  assert.match(en, /trySample: 'Try Sample'/);
  assert.match(zh, /trySample: '载入样张'/);
});
