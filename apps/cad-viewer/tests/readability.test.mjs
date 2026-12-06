// 两个真实用户问题的回归锁：
//  1) 一次拖入 8 个 DWG 只能打开 1 个 —— 入口曾把 paths[1..] 主动丢掉；
//  2) 标注文字发灰、被线稿穿过 —— ACI 8/9 中性灰在暗底上太暗，且普通 TEXT
//     没有像测量标注那样描边托底。
//
// 纯逻辑，不需要 node_modules（Node 22 剥类型）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { liftNeutralGrey } from "../src/lib/text.ts";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

// ---------------------------------------------------------------- 文字可读性

test("ACI 8 中灰提亮一档，但仍暗于 ACI 7 纯白（层级不抹平）", () => {
  const lifted = liftNeutralGrey(0x80, 0x80, 0x80);
  assert.deepEqual(lifted, [174, 174, 174]);
  assert.ok(lifted[0] > 0x80, "中灰必须提亮");
  assert.ok(lifted[0] < 255, "不能提亮到和房间名的白字一样");
});

test("ACI 9 浅灰只小幅提亮，白色不溢出", () => {
  assert.deepEqual(liftNeutralGrey(0xc0, 0xc0, 0xc0), [210, 210, 210]);
  assert.deepEqual(liftNeutralGrey(255, 255, 255), [255, 255, 255]);
});

test("彩色实体保持原色 —— 黄色标注、洋红墙线的图层语义不能被抹掉", () => {
  assert.deepEqual(liftNeutralGrey(255, 255, 0), [255, 255, 0]);
  assert.deepEqual(liftNeutralGrey(255, 0, 255), [255, 0, 255]);
  // 三通道差 12 以内算中性灰，超过就算彩色。
  assert.deepEqual(liftNeutralGrey(130, 128, 126), [176, 174, 172]);
  assert.deepEqual(liftNeutralGrey(140, 128, 126), [140, 128, 126]);
});

test("接近黑的字不提亮，避免被关掉的图层误读成有效标注", () => {
  assert.deepEqual(liftNeutralGrey(40, 40, 40), [40, 40, 40]);
  assert.deepEqual(liftNeutralGrey(69, 69, 69), [69, 69, 69]);
});

test("普通 TEXT 描边托底：先 strokeText 再 fillText，宽度跟字号走", () => {
  const text = read("../src/lib/text.ts");
  assert.match(text, /ctx\.strokeText\(lines\[i\], 0, dy\);[\s\S]{0,60}ctx\.fillText\(lines\[i\], 0, dy\)/);
  assert.match(text, /lineWidth = Math\.max\(2, Math\.min\(hPx \* 0\.14, 5\)\)/);
  // 白纸导出必须换白色描边，不能把黑字勾成黑边。
  assert.match(read("../src/lib/export.ts"), /haloColor: pal\.mono \? "rgba\(255,255,255,0\.92\)"/);
});

// ---------------------------------------------------------------- 多文件打开

test("三个入口都不再只取第一个：对话框可多选、拖拽/冷启动/事件走批量", () => {
  const app = read("../src/App.svelte");
  assert.match(app, /multiple: true/);
  assert.doesNotMatch(app, /openFirst/, "openFirst 是丢掉其余 7 个文件的元凶");
  assert.doesNotMatch(app, /oneFileOnly/, "「一次只能打开一个」提示不该再出现");
  assert.match(app, /void openFiles\(paths\)/);
  assert.match(app, /openPaths\(e\.payload\)/);
});

test("批量打开串行执行，并过滤非 CAD 后缀", () => {
  const state = read("../src/lib/state.svelte.ts");
  assert.match(state, /export async function openFiles/);
  assert.match(state, /await openFile\(valid\[i\]/);
  assert.ok(state.includes("/\\.(dxf|dwg)$/i.test(p)"));
});

test("标签切换同步场景、图层、相机，并清掉专属测量态", () => {
  const state = read("../src/lib/state.svelte.ts");
  for (const fn of ["switchTab", "closeTab", "syncTabToApp"]) {
    assert.match(state, new RegExp(`function ${fn}\\(`));
  }
  assert.match(state, /cur\.camera = app\.camera\.scale > 0/);
  assert.match(state, /app\.measureResult = null;\s*app\.chainPoints = \[\]/);
  // Viewer 必须按标签恢复相机，否则切回来视角会跳。
  assert.match(read("../src/components/Viewer.svelte"), /app\.activeTab !== lastTab/);
});

test("标签栏只在 2 张以上出现（单张时页头已有 file-chip，不重复占高）", () => {
  const app = read("../src/App.svelte");
  assert.match(app, /\{#if app\.tabs\.length > 1\}/);
  assert.match(app, /class="tabstrip" role="tablist"/);
});
