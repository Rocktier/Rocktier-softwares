/**
 * packages/core-ui 的检查更新逻辑单测。
 *
 * 跑法：node --experimental-strip-types --test packages/core-ui/tests/*.test.ts
 *
 * 重点钉住两条曾经出过事的判定：
 *   ① `available` 必须同时有 result —— 状态先变、结果后到的中间态会闪一帧
 *      「获取 vundefined」；
 *   ② `failed` 给的是发布页兜底入口，不是重试。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  UPDATE_STATE_KEYS,
  updateBody,
  updateFooterAction,
  updateVersionLine,
  type UpdateResult,
} from "../src/updates.ts";

const result: UpdateResult = {
  latest: "1.3.0",
  url: "https://example.com/v1.3.0",
  hasUpdate: true,
  checkedAt: 1_700_000_000_000,
};

test("updateFooterAction：五种状态页脚各出什么", () => {
  assert.equal(updateFooterAction("idle", null), "none");
  assert.equal(updateFooterAction("checking", null), "none");
  assert.equal(updateFooterAction("uptodate", result), "none");
  assert.equal(updateFooterAction("failed", null), "openReleases");
  assert.equal(updateFooterAction("available", result), "download");
});

test("updateFooterAction：available 但 result 未到 → 不画下载按钮", () => {
  assert.equal(updateFooterAction("available", null), "none");
});

test("updateBody：idle 返回 null（调用方什么都不画）", () => {
  assert.equal(updateBody("idle", null, "1.0.0"), null);
});

test("updateBody：四个状态各自的消息键与第二行", () => {
  assert.deepEqual(updateBody("checking", null, "1.0.0"), {
    messageKey: "update.checking",
    note: { key: "update.privacyNote" },
  });
  assert.deepEqual(updateBody("uptodate", null, "1.0.0"), {
    messageKey: "update.upToDate",
    note: { text: "v1.0.0" },
  });
  assert.deepEqual(updateBody("failed", null, "1.0.0"), {
    messageKey: "update.failed",
    note: { key: "update.openReleasesHint" },
  });
});

test("updateBody：available 带版本对比，缺 result 时返回 null", () => {
  assert.deepEqual(updateBody("available", result, "1.0.0"), {
    messageKey: "update.available",
    note: { text: "v1.0.0 → v1.3.0" },
  });
  assert.equal(updateBody("available", null, "1.0.0"), null);
});

test("updateVersionLine：非 available 只给当前版本", () => {
  assert.equal(updateVersionLine("checking", null, "1.0.0"), "v1.0.0");
  assert.equal(updateVersionLine("available", result, "1.0.0"), "v1.0.0 → v1.3.0");
});

test("UPDATE_STATE_KEYS 覆盖除 idle 外的四种状态", () => {
  assert.deepEqual(Object.keys(UPDATE_STATE_KEYS).sort(), [
    "available",
    "checking",
    "failed",
    "uptodate",
  ]);
  assert.equal(UPDATE_STATE_KEYS.available, "update.available");
});
