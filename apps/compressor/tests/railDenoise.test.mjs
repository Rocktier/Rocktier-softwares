// §二-2 ①「右侧检查器去噪」的接线判据：说明性段落必须离开面板正文，
// 只挂在节标题旁的 (i) 上；(i) 必须把同一段话同时交给鼠标（title）与读屏（aria-label）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "..", p), "utf8").replace(/\r\n/g, "\n");

const app = read("src/App.tsx");
const tip = read("src/components/InfoTip.tsx");
const css = read("src/styles.css");

const rail = () => {
  const i = app.indexOf('<aside className="rail"');
  assert.notEqual(i, -1, "找不到右栏 aside");
  return app.slice(i, app.indexOf("</aside>", i));
};

test("三段解释性小字不再直接铺在面板里", () => {
  const r = rail();
  for (const [label, en] of [
    ["元数据隐私段", "Stripped by default for privacy"],
    ["目标大小范围说明", "Applies to images only"],
    ["质量自动接管", "quality is auto-tuned to hit it"],
  ]) {
    assert.doesNotMatch(
      r.replace(/<InfoTip[\s\S]*?\/>/g, ""),
      new RegExp(en.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      `${label} 仍以面板正文形式出现`,
    );
  }
});

test("说明改由节标题旁的 (i) 承载，且三段都在", () => {
  const tips = rail().match(/<InfoTip[\s\S]*?\/>/g) ?? [];
  assert.equal(tips.length, 3, `面板里应有 3 个 (i)，实得 ${tips.length}`);
  const all = tips.join("\n");
  for (const en of [
    "Stripped by default for privacy",
    "Applies to images only",
    "quality is auto-tuned to hit it",
  ]) {
    assert.ok(all.includes(en), `(i) 里缺少说明：${en}`);
  }
});

test("(i) 同时给鼠标与读屏，且留在标签行内", () => {
  assert.match(tip, /title=\{text\}/, "InfoTip 没挂 title");
  assert.match(tip, /aria-label=\{text\}/, "InfoTip 没挂 aria-label —— 只有鼠标用户拿得到说明");
  assert.match(tip, /type="button"/, "(i) 必须是显式 button（避免落进 form 默认提交）");
  for (const cls of [".sec-head", ".info-tip"]) {
    assert.ok(css.includes(cls), `styles.css 缺 ${cls} —— 标题与 (i) 同行无样式`);
  }
  assert.ok(
    (rail().match(/<div className="sec-head">/g) ?? []).length === 3,
    "三个 (i) 必须落在 .sec-head 里，否则会挤乱标题间距",
  );
});

test("当前档的一行说明保留（是结果，不是说明书）", () => {
  assert.match(
    rail(),
    /activeProfile && profileDesc\(activeProfile\)[\s\S]{0,80}className="note"/,
    "选中档的一行说明被误删 —— §二-2 ① 只搬走说明书，不搬当前状态",
  );
});
