/**
 * packages/core-ui 的许可逻辑单测。
 *
 * 跑法（本机无 node_modules，靠 Node 22 自带类型剥除）：
 *   node --experimental-strip-types --test packages/core-ui/tests/*.test.ts
 *
 * 为什么值得单独立一份：这段逻辑原先在 6 款里各写一遍，其中 journal 少了
 * 退款与设备到顶两支、compressor 与 cad-viewer 各缺一支。判据能查「键在不在」，
 * 查不了「归类对不对」，所以这里逐条钉住语义。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ACTIVATE_ERROR_KEYS,
  LICENSE_STATE_KEYS,
  classifyActivateError,
  licenseFlags,
  licenseState,
  type LicenseInfo,
} from "../src/license.ts";

function info(patch: Partial<LicenseInfo> = {}): LicenseInfo {
  return {
    status: "trial",
    daysLeft: 9,
    product: "P2W",
    enforcing: true,
    channel: "direct",
    activationConfigured: true,
    txn: null,
    ...patch,
  };
}

test("classifyActivateError：offline 是精确等值，不做子串匹配", () => {
  assert.equal(classifyActivateError(new Error("offline")), "offline");
  // 含 offline 但不等值的不算 —— 否则「offline_mode_disabled」这类也会被当成断网
  assert.equal(classifyActivateError(new Error("activation offline failed")), "invalid");
});

test("classifyActivateError：四种后端错误码各归各位", () => {
  assert.equal(classifyActivateError(new Error("WRONG_PRODUCT: FL only")), "wrongProduct");
  assert.equal(classifyActivateError(new Error("REFUNDED")), "refunded");
  assert.equal(classifyActivateError(new Error("DEVICE_LIMIT: 3/3")), "deviceLimit");
  assert.equal(classifyActivateError(new Error("SIGNATURE_BAD")), "invalid");
});

test("classifyActivateError：同时含两段时按 产品不符 → 已退款 → 设备到顶 取第一个", () => {
  // 后端拿字符串拼错误，这种回执真出现过
  assert.equal(classifyActivateError(new Error("WRONG_PRODUCT REFUNDED")), "wrongProduct");
  assert.equal(classifyActivateError(new Error("REFUNDED DEVICE_LIMIT")), "refunded");
});

test("classifyActivateError：非 Error 也能归类，不抛", () => {
  assert.equal(classifyActivateError("REFUNDED"), "refunded");
  assert.equal(classifyActivateError(undefined), "invalid");
  assert.equal(classifyActivateError({ message: "DEVICE_LIMIT" }), "invalid");
});

test("licenseState：五种呈现", () => {
  assert.equal(licenseState(null), "loading");
  assert.equal(licenseState(info({ status: "licensed", product: "FL" })), "licensedFamily");
  assert.equal(licenseState(info({ status: "licensed", product: "PDF" })), "licensed");
  assert.equal(licenseState(info({ status: "expired" })), "expired");
  assert.equal(licenseState(info({ status: "trial" })), "trial");
});

test("licenseState：product 为 null 的 licensed 不算全家桶", () => {
  assert.equal(licenseState(info({ status: "licensed", product: null })), "licensed");
});

test("键表齐全，且 trial 用的是历史命名 trialLeft", () => {
  assert.deepEqual(Object.keys(LICENSE_STATE_KEYS).sort(), [
    "expired",
    "licensed",
    "licensedFamily",
    "loading",
    "trial",
  ]);
  assert.equal(LICENSE_STATE_KEYS.trial, "license.trialLeft");
  assert.deepEqual(Object.keys(ACTIVATE_ERROR_KEYS).sort(), [
    "deviceLimit",
    "invalid",
    "offline",
    "refunded",
    "wrongProduct",
  ]);
});

test("licenseFlags：商店版与未配置公钥两处开关", () => {
  assert.equal(licenseFlags(info({ channel: "store" })).isStore, true);
  assert.equal(licenseFlags(info({ channel: "direct" })).isStore, false);
  // activationConfigured 缺省（老版本后端不带这个字段）按可激活处理
  const legacy = info();
  delete (legacy as Partial<LicenseInfo>).activationConfigured;
  assert.equal(licenseFlags(legacy).canActivate, true);
  assert.equal(licenseFlags(info({ activationConfigured: false })).canActivate, false);
  assert.equal(licenseFlags(null).licensed, false);
});
