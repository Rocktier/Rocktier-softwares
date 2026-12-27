import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../src/types/index.ts", import.meta.url), "utf8");
const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const toolbar = readFileSync(new URL("../src/components/Toolbar.tsx", import.meta.url), "utf8");
const en = readFileSync(new URL("../src/i18n/en.ts", import.meta.url), "utf8");
const zh = readFileSync(new URL("../src/i18n/zh.ts", import.meta.url), "utf8");

test("C3-b: Markdown Try Sample covers code/table/Mermaid/LaTeX/outline", () => {
  assert.match(src, /export const TRY_SAMPLE_DOCUMENT/);
  assert.match(src, /rust\n#\[derive\(Clone, Debug\)\]/);
  assert.match(src, /\| Module \| Responsibility \|/);
  assert.match(src, /mermaid\nflowchart LR/);
  assert.match(src, /\$\$/);
  assert.match(src, /## 2\. Architecture/);
  assert.match(app, /doLoadSample/);
  assert.match(app, /onTrySample=\{doLoadSample\}/);
  assert.match(toolbar, /onTrySample/);
  assert.match(en, /trySample: 'Try Sample'/);
  assert.match(zh, /trySample: '载入样张'/);
});
