// Batch C2：Journal 自动上锁 + 一键老板键 + 52 周本地像素热力图单测。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  autoLockIdleMs,
  isQuickLockShortcut,
  parseAutoLockMode,
} from "../src/utils/autoLock.ts";
import { buildYearHeatmap, heatmapLevel } from "../src/utils/heatmap.ts";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "..", p), "utf8");

test("autoLock：档位解析、空闲毫秒映射与一键老板键判定", () => {
  assert.equal(parseAutoLockMode("5m"), "5m");
  assert.equal(parseAutoLockMode("blur"), "blur");
  assert.equal(parseAutoLockMode("invalid"), "off");
  assert.equal(autoLockIdleMs("off"), null);
  assert.equal(autoLockIdleMs("1m"), 60_000);
  assert.equal(autoLockIdleMs("5m"), 300_000);
  assert.equal(autoLockIdleMs("15m"), 900_000);
  assert.equal(autoLockIdleMs("blur"), null);

  assert.equal(isQuickLockShortcut({ key: "L", metaKey: true, shiftKey: true }), true);
  assert.equal(isQuickLockShortcut({ key: "l", ctrlKey: true, shiftKey: true }), true);
  assert.equal(isQuickLockShortcut({ key: "l", metaKey: true, shiftKey: false }), false);
  assert.equal(isQuickLockShortcut({ key: "l", metaKey: true, shiftKey: true, altKey: true }), false);
});

test("buildYearHeatmap：52 周 364 格、字数分级与连续天数准确", () => {
  assert.equal(heatmapLevel(0), 0);
  assert.equal(heatmapLevel(50), 1);
  assert.equal(heatmapLevel(200), 2);
  assert.equal(heatmapLevel(500), 3);
  assert.equal(heatmapLevel(1000), 4);

  const end = new Date(2026, 11, 27); // 2026-12-27
  const entries = {
    "2026-12-27": { word_count: 900, mood: "happy" },
    "2026-12-26": { word_count: 250, mood: "calm" },
    "2026-12-25": { word_count: 60, mood: null },
  };
  const hm = buildYearHeatmap(entries, end, 52);
  assert.equal(hm.cells.length, 364);
  assert.equal(hm.activeDays, 3);
  assert.equal(hm.currentStreak, 3);
  assert.equal(hm.cells[hm.cells.length - 1].iso, "2026-12-27");
  assert.equal(hm.cells[hm.cells.length - 1].level, 4);
});

test("Journal 自动锁与热力图接线在位且不使用字面圆角", () => {
  const shell = read("src/components/AppShell.tsx");
  const settings = read("src/components/Settings.tsx");
  const cal = read("src/components/Calendar.tsx");
  const css = read("src/styles/global.css");

  assert.match(shell, /isQuickLockShortcut/);
  assert.match(shell, /autoLockIdleMs/);
  assert.match(settings, /AUTO_LOCK_MODES/);
  assert.match(cal, /buildYearHeatmap/);
  assert.match(css, /\.hm-cell[\s\S]*border-radius:\s*var\(--radius-4\)/);
  assert.match(css, /\.autolock-btn[\s\S]*border-radius:\s*var\(--radius-8\)/);
});
