// 阶段 349 · P1-④：生成新文件之后要有「体积前后对比 + 在当前窗口接着编辑」。
//
// 数字部分全走 sizeCompare 这个纯函数，规则钉在这里：
//   ① 产物字节拿不到（后端 stat 失败为 0）→ 整条不报，宁可不说；
//   ② 输入基线拿不到 → 只报产物体积，不虚构百分比；
//   ③ 变大要说 +14%，一样大要说 ±0%，压缩不是必然变小；
//   ④ 变化不足 1% 保留一位小数，否则用户会以为白忙一场。
// 后半段是挂载方式的静态断言：接力必须走带未保存守卫的 requestOpen。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { formatBytes, sizeCompare } from "../src/utils.ts";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (rel) => readFileSync(join(APP, rel), "utf8");

const MB = 1024 * 1024;

test("formatBytes：1024 进制，B 与 ≥100 不留小数", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1023), "1023 B");
  assert.equal(formatBytes(1024), "1.0 KB");
  assert.equal(formatBytes(100 * 1024), "100 KB");
  assert.equal(formatBytes(18.4 * MB), "18.4 MB");
});

test("变小：给前 → 后与百分比", () => {
  const c = sizeCompare(18.4 * MB, 2.1 * MB);
  assert.equal(c.sizes, "18.4 MB → 2.1 MB");
  assert.equal(c.delta, "-89%");
  assert.equal(c.grew, false);
});

test("变大：换语气，不许报成节省", () => {
  const c = sizeCompare(2 * MB, 2.3 * MB);
  assert.equal(c.delta, "+15%");
  assert.equal(c.grew, true);
});

test("一模一样：说 ±0%，不是省略", () => {
  assert.equal(sizeCompare(5 * MB, 5 * MB).delta, "±0%");
});

test("不足 1% 的收缩保留一位小数（0.4% 不能显示成没变）", () => {
  const c = sizeCompare(10 * MB, 10 * MB * 0.996);
  assert.match(c.delta, /^-0\.4%$/);
  assert.equal(c.grew, false);
});

test("没有基线：只报产物体积，不给百分比", () => {
  for (const before of [null, undefined, 0]) {
    const c = sizeCompare(before, 3 * MB);
    assert.equal(c.sizes, "3.0 MB");
    assert.equal(c.delta, null);
  }
});

test("产物字节拿不到：整条对比不报", () => {
  assert.equal(sizeCompare(10 * MB, 0), null);
  assert.equal(sizeCompare(10 * MB, -1), null);
});

test("拆分多文件：总和由调用方算好，组件只说明是几个文件", () => {
  const parts = [{ path: "/o/a.pdf", size: 2 * MB }, { path: "/o/b.pdf", size: 3 * MB }];
  const total = parts.reduce((s, p) => s + p.size, 0);
  assert.equal(sizeCompare(20 * MB, total).sizes, "20.0 MB → 5.0 MB");
});

/* ── 挂载方式 ───────────────────────────────────────────────────── */

test("三个工具完成后都渲染收尾条", () => {
  for (const f of ["CompressDialog", "MergeDialog", "SplitPanel"]) {
    const src = read(`src/components/${f}.tsx`);
    assert.match(src, /import \{ ResultSummary \} from '\.\/ResultSummary'/, `${f} 没挂收尾条`);
    assert.match(src, /<ResultSummary/, `${f} 未渲染 ResultSummary`);
    assert.match(src, /before=\{/, `${f} 没给基线体积`);
  }
});

test("接力的目的地是「当前窗口」：走守卫，不裸调 runOpen", () => {
  const app = read("src/App.tsx");
  const relay = app.slice(app.indexOf("const openResultHere"));
  assert.match(relay.slice(0, 400), /requestOpen\(path\)/, "接力必须走 requestOpen（未保存守卫）");
  assert.match(relay.slice(0, 400), /setDialog\(null\)/, "接力要先收掉工具面板/对话框");
  // 三个挂载点都得把接力传下去，少一个就等于那个工具没有下一步。
  for (const name of ["SplitPanel", "MergeDialog", "CompressDialog"]) {
    assert.ok(app.includes("onOpenResult={openResultHere}"), `${name} 缺 onOpenResult`);
  }
});

test("完成后不再静默关窗（否则结论与接力一起消失）", () => {
  const compress = read("src/components/CompressDialog.tsx");
  assert.doesNotMatch(compress, /if \(failure === null\) onClose\(\)/, "压缩成功仍会立刻关窗");
  const merge = read("src/components/MergeDialog.tsx");
  assert.doesNotMatch(merge, /if \(result\) onClose\(\)/, "合并成功仍会立刻关窗");
});

test("收尾条的样式与类名成对存在", () => {
  const css = read("src/styles/app.css");
  for (const cls of ["result-strip", "result-sizes", "result-delta", "result-count"]) {
    assert.ok(css.includes(`.${cls} {`), `样式缺 .${cls}`);
  }
  // 变大与变小不能同色，语气不同。
  assert.match(css, /\.result-delta\.is-up \{[\s\S]{0,80}--warning/);
});

test("中英键齐（收尾条 + 拆分「打开第 1 个」）", () => {
  const en = read("src/i18n/en.ts");
  const zh = read("src/i18n/zh.ts");
  for (const key of ["files:", "relay:", "done:"]) {
    assert.ok(en.includes(key) && zh.includes(key), `result.${key} 缺一侧`);
  }
  assert.ok(en.includes("openFirst:") && zh.includes("openFirst:"), "split.openFirst 缺一侧");
});
