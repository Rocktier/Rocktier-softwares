// 阶段 346 · 子包四：PDF 空态「Try a sample」全链路契约。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("DropZone 提供示例入口并使用词条", () => {
  const dz = read("src/components/DropZone.tsx");
  assert.match(dz, /onTrySample: \(\) => void/);
  assert.match(dz, /onClick=\{onTrySample\}/);
  assert.match(dz, /t\('empty\.trySample'\)/);
});

test("App 调 sample_document 后走 openFile", () => {
  const app = read("src/App.tsx");
  assert.match(app, /invoke<string>\('sample_document'\)/);
  assert.match(app, /await openFile\(p\)/);
});

test("中英词条齐全", () => {
  assert.match(read("src/i18n/en.ts"), /trySample: 'Try a sample'/);
  assert.match(read("src/i18n/zh.ts"), /trySample: '用示例试一试'/);
});

test("后端命令内嵌示例 PDF 并注册", () => {
  const rs = read("src-tauri/src/main.rs");
  assert.match(rs, /fn sample_document\(app: tauri::AppHandle\)/);
  assert.match(rs, /include_bytes!\("\.\.\/\.\.\/store-assets\/demo-report\.pdf"\)/);
  assert.match(rs, /build_menu,\s*\n\s*sample_document,/);
});