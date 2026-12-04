import { test } from "node:test";
import assert from "node:assert/strict";
import { pickOnThisDay } from "../src/utils/otd.ts";
import { todayISO } from "../src/utils/date.ts";

const d = (date, word_count = 100) => ({ date, word_count });

test("只取同月同日，且必须早于今年", () => {
  const list = [
    d("2023-09-14"),
    d("2024-09-14"),
    d("2024-09-15"), // 差一天
    d("2025-09-14"), // 今年 —— 用户正在写，不能算「那年」
    d("2026-09-14"), // 未来（外部写入/系统时间错乱）
  ];
  const hits = pickOnThisDay(list, "2025-09-14");
  assert.deepEqual(
    hits.map((h) => h.date),
    ["2024-09-14", "2023-09-14"],
  );
});

test("近的那年排前面（去年比五年前更可能被点开）", () => {
  const list = [d("2019-01-01"), d("2024-01-01"), d("2021-01-01")];
  const hits = pickOnThisDay(list, "2025-01-01");
  assert.deepEqual(
    hits.map((h) => h.date),
    ["2024-01-01", "2021-01-01", "2019-01-01"],
  );
});

test("上限默认 3：超过三年就不是「那年今日」而是列表了", () => {
  const list = ["2020", "2021", "2022", "2023", "2024"].map((y) => d(`${y}-06-01`));
  assert.equal(pickOnThisDay(list, "2025-06-01").length, 3);
  assert.equal(pickOnThisDay(list, "2025-06-01", 1).length, 1);
  assert.equal(pickOnThisDay(list, "2025-06-01", 0).length, 0);
});

test("今年的今天不算 —— 正在写的这一篇不能出现在「那年」里", () => {
  assert.deepEqual(pickOnThisDay([d("2025-06-01")], "2025-06-01"), []);
});

test("坏数据不抛异常：长度不足的日期串直接跳过", () => {
  const list = [d("2024-06"), d(""), d("2024-06-01"), d("not-a-date"), { date: null, word_count: 0 }];
  const hits = pickOnThisDay(list, "2025-06-01");
  assert.deepEqual(
    hits.map((h) => h.date),
    ["2024-06-01"],
  );
});

test("today 本身坏掉时返回空表，不用半截字符串去比", () => {
  assert.deepEqual(pickOnThisDay([d("2024-06-01")], "2025-06"), []);
  assert.deepEqual(pickOnThisDay([d("2024-06-01")], ""), []);
});

test("空列表原样返回空表（新装用户不该看到任何容器）", () => {
  assert.deepEqual(pickOnThisDay([], "2025-06-01"), []);
});

test("todayISO 用本地日期，不落进 UTC 的昨天", () => {
  // UTC+8 的凌晨 00:30：toISOString() 会给出前一天的 UTC 日期
  const local = new Date(2025, 0, 1, 0, 30, 0);
  assert.equal(todayISO(local), "2025-01-01");
  // 月末进位
  assert.equal(todayISO(new Date(2025, 11, 31, 23, 59, 0)), "2025-12-31");
  // 单数字补零
  assert.equal(todayISO(new Date(2025, 2, 5, 12, 0, 0)), "2025-03-05");
});
