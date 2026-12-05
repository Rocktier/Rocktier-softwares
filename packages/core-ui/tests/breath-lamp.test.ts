/**
 * 抬头呼吸灯状态迁移单测。
 *
 * 跑法：node --experimental-strip-types --test packages/core-ui/tests/*.test.ts
 *
 * 钉住三条：
 *   ① 忙转闲的那一拍必须进 `done`——否则「完成」这一档永远不会出现，
 *      tokens.css 里的 `[data-state="done"]` 就是死选择器；
 *   ② `done` 不能在常亮窗口内被一次无关重渲染打回 `idle`；
 *   ③ 空闲起步必须是 `idle`——首次渲染就闪一次「完成」是假的。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { nextLampState, BREATH_DONE_MS } from "../src/breath-lamp.ts";

test("忙转闲进 done，常亮窗口内保持 done，窗口结束由调用方送回 idle", () => {
  assert.equal(nextLampState("idle", true), "busy");
  assert.equal(nextLampState("busy", false), "done");
  assert.equal(nextLampState("done", false), "done"); // 窗口内
  assert.equal(nextLampState("done", true), "busy"); // 窗口内又开始新一件事
});

test("空闲起步不闪完成", () => {
  assert.equal(nextLampState("idle", false), "idle");
});

test("完成档常亮 3s（与 tokens.css 注释一致）", () => {
  assert.equal(BREATH_DONE_MS, 3000);
});
