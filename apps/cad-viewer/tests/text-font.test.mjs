// MTEXT \f 字体族 → canvas 字体栈。纯字符串处理，不需要 node_modules
// （Node 22 剥类型）。
import { test } from "node:test";
import assert from "node:assert/strict";

import { fontStack, DEFAULT_FONT_STACK } from "../src/lib/text.ts";

test("没有 \\f 时保持既有默认栈", () => {
  assert.equal(fontStack(undefined), DEFAULT_FONT_STACK);
  assert.equal(fontStack(""), DEFAULT_FONT_STACK);
  assert.equal(fontStack("   "), DEFAULT_FONT_STACK);
});

test("宋体优先用图面点名的字族，再落两端的衬线回退", () => {
  const s = fontStack("SimSun");
  assert.ok(s.startsWith('"SimSun"'), s);
  assert.match(s, /Songti SC/);
  assert.match(s, /serif/);
  // 黑体不能被归到衬线类
  const hei = fontStack("SimHei");
  assert.ok(hei.startsWith('"SimHei"'), hei);
  assert.match(hei, /PingFang SC/);
  assert.match(hei, /sans-serif/);
});

test("楷体 / 仿宋 / 幼圆各走各的回退", () => {
  assert.match(fontStack("KaiTi_GB2312"), /Kaiti SC/);
  assert.match(fontStack("FangSong"), /FangSong/);
  assert.match(fontStack("YouYuan"), /Yuanti SC/);
});

test("竖排前缀 @ 与扩展名要从字族名里剥掉", () => {
  assert.ok(fontStack("@SimHei").startsWith('"SimHei"'), fontStack("@SimHei"));
  assert.ok(fontStack("gbenor.shx").startsWith('"gbenor"'), fontStack("gbenor.shx"));
});

test("SHX 笔画字体系统里没有，落无衬线而不是消失", () => {
  for (const name of ["txt", "simplex", "romans", "hztxt", "TSSD_ENG"]) {
    const s = fontStack(name);
    assert.ok(s.includes("sans-serif"), `${name} → ${s}`);
  }
});

test("含引号/分号/冒号的名字不能拼进 CSS 栈", () => {
  const s = fontStack('Bad"; background: red; "');
  // `ctx.font` 的整套值是一个解析单元：一个 `;` 或 `:` 就整条作废，
  // canvas 不报错，只是继续用上一个字体 —— 所以这里必须一个都不剩。
  assert.ok(!/[;:]/.test(s), s);
  assert.equal((s.match(/"/g) || []).length % 2, 0, `引号必须成对: ${s}`);
});
