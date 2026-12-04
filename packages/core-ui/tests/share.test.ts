/**
 * packages/core-ui 的系统共享封装单测。
 *
 * 跑法：node --experimental-strip-types --test packages/core-ui/tests/*.test.ts
 *
 * 重点钉住三条：
 *   ① 空路径不能发出去 —— 后端会弹一个空菜单，用户点了没反应还找不到原因；
 *   ② 非 macOS 的错误必须归成 `unsupported` 而不是 `failed`，否则 Windows 上
 *      每次点「共享」都要弹一次错误（而入口本该在那边根本不出现）；
 *   ③ 重复路径要去掉 —— 共享菜单里出现两个同名条目，用户会以为文件有两份。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { SHARE_COMMAND, classifyShareError, shareFiles, type InvokeLike } from "../src/share.ts";

/** 记录调用参数的假 invoke。`reject` 给了就抛。 */
function fakeInvoke(reject?: unknown): InvokeLike & { calls: { cmd: string; args?: Record<string, unknown> }[] } {
  const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
  const fn = (async (cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args });
    if (reject !== undefined) throw reject;
    return undefined;
  }) as InvokeLike & { calls: typeof calls };
  fn.calls = calls;
  return fn;
}

test("shareFiles：正常路径走 share_items，参数是 { paths }", async () => {
  const invoke = fakeInvoke();
  const r = await shareFiles(invoke, ["/tmp/a.pdf"]);
  assert.equal(r.status, "shared");
  assert.equal(invoke.calls.length, 1);
  assert.equal(invoke.calls[0].cmd, SHARE_COMMAND);
  assert.deepEqual(invoke.calls[0].args, { paths: ["/tmp/a.pdf"] });
});

test("shareFiles：空数组不调后端", async () => {
  const invoke = fakeInvoke();
  const r = await shareFiles(invoke, []);
  assert.equal(r.status, "empty");
  assert.equal(invoke.calls.length, 0);
});

test("shareFiles：只有空串/空值也算没有可共享对象", async () => {
  const invoke = fakeInvoke();
  const r = await shareFiles(invoke, ["", "", "   "]);
  // 注意 "   " 是长度 3 的字符串 —— 它不是合法路径，但也不该在这里被当成空。
  // 这一条钉的是「长度 0 才丢」，别把空白字符当路径清掉（路径里真有空格）。
  assert.equal(r.status, "shared");
  assert.deepEqual(invoke.calls[0].args, { paths: ["   "] });
});

test("shareFiles：重复路径只发一次", async () => {
  const invoke = fakeInvoke();
  await shareFiles(invoke, ["/tmp/a.pdf", "/tmp/a.pdf", "/tmp/b.pdf"]);
  assert.deepEqual(invoke.calls[0].args, { paths: ["/tmp/a.pdf", "/tmp/b.pdf"] });
});

test("shareFiles：非 macOS 的后端错误归成 unsupported", async () => {
  const invoke = fakeInvoke("native share sheet is only available on macOS");
  const r = await shareFiles(invoke, ["/tmp/a.pdf"]);
  assert.equal(r.status, "unsupported");
  assert.equal(r.error, undefined);
});

test("shareFiles：其他失败带出原始原因", async () => {
  const invoke = fakeInvoke("sharing timed out");
  const r = await shareFiles(invoke, ["/tmp/a.pdf"]);
  assert.equal(r.status, "failed");
  assert.equal(r.error, "sharing timed out");
});

test("classifyShareError：字符串 / Error / 其他三种形状都能归因", () => {
  assert.equal(classifyShareError("only available on macOS").status, "unsupported");
  assert.equal(classifyShareError(new Error("native share sheet is only available on macOS")).status, "unsupported");
  assert.equal(classifyShareError(new Error("boom")).status, "failed");
  assert.equal(classifyShareError(new Error("boom")).error, "boom");
  assert.equal(classifyShareError(undefined).status, "failed");
  // null / undefined 不能变成字符串 "undefined" 露给用户。
  assert.equal(classifyShareError(undefined).error, "");
});
