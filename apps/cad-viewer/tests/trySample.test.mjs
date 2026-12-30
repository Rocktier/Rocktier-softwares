// 阶段 346 · 子包四：CAD Viewer 空态「Try a sample」全链路契约。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("空态按钮经 Stage 透传", () => {
  const empty = read("src/components/EmptyState.svelte");
  assert.match(empty, /onTrySample/);
  assert.match(empty, /onclick=\{onTrySample\}/);
  // 次按钮须用 .btn.ghosty（自适应文字宽度），不得用 40×40 的图标类 .ghost：
  // 否则德语/中文长标签被挤进 40px 方框，与主 CTA 视觉重叠（2026-12-30 实机截图）。
  assert.match(empty, /<button class="btn ghosty" onclick=\{onTrySample\}>/);
  assert.doesNotMatch(empty, /class="btn ghost"/);
  const stage = read("src/components/Stage.svelte");
  assert.match(stage, /<EmptyState \{onOpen\} \{onTrySample\} \/>/);
});

test("App 调 sample_drawing 后走 openFiles", () => {
  const app = read("src/App.svelte");
  assert.match(app, /invoke<string>\("sample_drawing"\)/);
  assert.match(app, /await openFiles\(\[p\]\)/);
  assert.match(app, /onTrySample=\{trySample\}/);
});

test("中英词条齐全", () => {
  const i18n = read("src/lib/i18n.svelte.ts");
  assert.match(i18n, /trySample: "用示例试一试"/);
  assert.match(i18n, /trySample: "Try a sample"/);
});

test("后端命令内嵌示例 DXF 并注册", () => {
  const rs = read("src-tauri/src/lib.rs");
  assert.match(rs, /fn sample_drawing\(app: tauri::AppHandle\)/);
  assert.match(rs, /include_bytes!\("\.\.\/\.\.\/fixtures\/01_fan\.dxf"\)/);
  assert.match(rs, /\bsample_drawing,\s*\n\s*commands::open_drawing/);
});