// Journal 情绪分布 + 词频。纯逻辑，不碰 Tauri / React。
import { test } from "node:test";
import assert from "node:assert/strict";
import { moodStats, topWords, stripHtml } from "../src/utils/insights.ts";

test("情绪分布：按次数降序，空值不计", () => {
  const r = moodStats([
    { mood: "happy" },
    { mood: "sad" },
    { mood: "happy" },
    { mood: null },
    { mood: "happy" },
    { mood: "sad" },
  ]);
  assert.deepEqual(r, [
    { mood: "happy", count: 3 },
    { mood: "sad", count: 2 },
  ]);
});

test("自定义心情归并到 custom，不按文本散成多档", () => {
  const r = moodStats([
    { mood: "custom", custom_mood: "纠结" },
    { mood: "custom", custom_mood: "平静" },
  ]);
  assert.deepEqual(r, [{ mood: "custom", count: 2 }]);
});

test("同次数按键名稳定排序", () => {
  const r = moodStats([{ mood: "sad" }, { mood: "happy" }]);
  assert.deepEqual(r.map((x) => x.mood), ["happy", "sad"]);
});

test("stripHtml：编辑器存的富文本剥成纯文本", () => {
  assert.equal(stripHtml("<p>今天 <b>很好</b></p><p>见了朋友</p>"), "今天 很好 见了朋友 ");
  assert.equal(stripHtml("a&nbsp;&amp; b"), "a & b");
});

test("词频：中文按词切，虚词与单字不进榜", () => {
  const r = topWords(["今天的天气很好，今天的天空也很蓝。"], 5);
  const words = r.map((x) => x.word);
  assert.ok(words.includes("今天"), `应含「今天」，实得 ${words}`);
  assert.ok(!words.includes("的"), "单字虚词不该进榜");
  assert.equal(r[0].word, "今天");
  assert.equal(r[0].count, 2);
});

test("词频：英文大小写归一，脏 HTML 不影响", () => {
  const r = topWords(["<p>The project runs. The project is good.</p>"], 5);
  assert.equal(r[0].word, "project");
  assert.equal(r[0].count, 2);
  assert.ok(!r.some((x) => x.word === "the"));
});

test("词频：limit 生效，空输入返回空", () => {
  assert.deepEqual(topWords([], 5), []);
  assert.deepEqual(topWords(["a b c"], 0), []);
  assert.ok(topWords(["one two three four five"], 2).length <= 2);
});

test("词频：多篇合并计数，纯数字不进榜", () => {
  const r = topWords(["2026 年度计划", "年度计划开始了"], 5);
  assert.ok(!r.some((x) => /^\d+$/.test(x.word)), "纯数字不该进榜");
  const year = r.find((x) => x.word === "年度");
  assert.ok(year && year.count === 2, `年度应计 2 次，实得 ${year?.count}`);
});
