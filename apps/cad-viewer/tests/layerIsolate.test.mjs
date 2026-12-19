// P0-1：CAD Viewer 隔离图层（Isolate）与上一图层状态（Previous）契约测试。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("DrawingTab 与 app 状态按标签保存 prevHidden", () => {
  const state = read("src/lib/state.svelte.ts");
  assert.match(state, /prevHidden:\s*null as number\[\] \| null/);
  assert.match(state, /prevHidden\?:\s*number\[\] \| null/);
  assert.match(state, /cur\.prevHidden\s*=\s*app\.prevHidden/);
  assert.match(state, /app\.prevHidden\s*=\s*tab\.prevHidden/);
});

test("LayersPanel 提供 isolate 与 restorePrev，并在批量操作前记录快照", () => {
  const panel = read("src/components/LayersPanel.svelte");
  assert.match(panel, /function isolate\(i: number\)/);
  assert.match(panel, /function restorePrev\(\)/);
  assert.match(panel, /function snapshotHidden\(\)/);
  assert.match(panel, /class="eye-btn isolate-btn"/);
  assert.match(panel, /disabled=\{app\.prevHidden === null\}/);
});

test("中英词条齐全", () => {
  const i18n = read("src/lib/i18n.svelte.ts");
  assert.match(i18n, /isolateLayer: "仅显示此图层"/);
  assert.match(i18n, /layerPrev: "上一步"/);
  assert.match(i18n, /isolateLayer: "Isolate layer"/);
  assert.match(i18n, /layerPrev: "Previous"/);
});
