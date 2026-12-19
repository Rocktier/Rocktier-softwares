// 2026-12-19 视觉轮（分割线把手 + InfoTip 毛玻璃浮层）的接线判据。
// 这批改动落地时一条测试都没有，「看着对」由人眼签字——本文件把三件真要求钉住：
// 分割位置只有一个来源、浮层走 portal 但不丢原生 title 语义、新动效进了减动效名单。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "..", p), "utf8").replace(/\r\n/g, "\n");
const app = read("src/App.tsx");
const css = read("src/styles.css");
const tip = read("src/components/InfoTip.tsx");

test("分割线只读一个来源：--split 与 clipPath 同变量", () => {
  const canvases = app.match(/className="cmp-canvas"[^\n]*--split/g) ?? [];
  assert.equal(canvases.length, 2, `行内与展开两处画布都要挂 --split，实测 ${canvases.length} 处`);
  assert.match(app, /clipPath: `inset\(0 0 0 \$\{expandSplit\}%\)`/, "行内 clipPath 没跟着 expandSplit");
  assert.match(app, /clipPath: `inset\(0 0 0 \$\{compareSplit\}%\)`/, "展开 clipPath 没跟着 compareSplit");
  assert.match(css, /\.cmp-canvas\s*\{[^}]*--split:\s*50%/s, "画布缺 50% 默认档：range 未触发时分割线没有位置");
  assert.match(css, /\.cmp-divider\s*\{[^}]*left:\s*var\(--split\)/s, "分割线没读 --split，写死就等于摆设");
});

test("把手挂在分割线里，且两条线都不吃点击", () => {
  assert.equal((app.match(/<span className="cmp-divider" aria-hidden="true">/g) ?? []).length, 2,
    "两处画布都要有可见分割线，且对辅助技术隐身（读数由 range 的 aria-label 承担）");
  assert.equal((app.match(/className="cmp-handle"/g) ?? []).length, 2, "把手得嵌在分割线内才跟着走");
  assert.match(css, /\.cmp-divider\s*\{[^}]*pointer-events:\s*none/s, "分割线拦住点击，range 就拖不动了");
  assert.match(css, /\.cmp-canvas\s*\{[^}]*position:\s*relative/s, "分割线是 absolute，画布必须是包含块");
});

test("InfoTip 用 portal 绕开 rail 裁切，同时保住原生 title 语义", () => {
  assert.match(tip, /createPortal\(/, "没走 portal —— rail 的 overflow 会把浮层裁掉（这正是本轮改它的理由）");
  assert.match(tip, /role="tooltip"/, "浮层要能被辅助技术认出来");
  assert.match(tip, /removeAttribute\("title"\)/, "显示时必须摘掉原生 title，否则自研浮层与系统 tooltip 叠着");
  assert.match(tip, /setAttribute\("title", text\)/, "隐藏后要把 title 还回去：静态契约仍要求 title/aria-label 在位");
  assert.match(tip, /typeof document !== "undefined"/, "无 DOM 环境（测试/SSR）里直接引用 document 会炸");
  assert.match(css, /\.info-popover\s*\{[^}]*position:\s*fixed/s, "portal 挂到 body 后要靠 fixed 定位");
  assert.match(css, /\.info-popover\s*\{[^}]*pointer-events:\s*none/s, "浮层若吃点击，鼠标移进去就再也不消失");
});

test("新动效进了减动效名单，且进入类动效走时长令牌", () => {
  const rm = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
  for (const sel of [".info-popover", ".cmp-handle"]) {
    assert.ok(rm.includes(sel), `减动效名单缺 ${sel}`);
  }
  assert.match(rm, /animation-duration:\s*0\.01ms !important/, "家族口径是压到 0.01ms，不是 animation: none");
  for (const kf of ["rt-panel-in", "rt-pulse-soft", "rt-tip-in"]) {
    assert.match(css, new RegExp(`@keyframes\\s+${kf}\\s*\\{`), `声明了 ${kf} 却没有 @keyframes 本体`);
  }
  // rt-pulse-soft 是循环呼吸（infinite），周期 1.4s 不属于任何时长档位——写字面量是有意保留，
  // 折叠它要先定「循环类动效有没有时长档」，已记台账，不在本断言射程内。
  assert.match(css, /animation:[^;]*rt-panel-in[^;]*var\(--dur-/, "rt-panel-in 没走时长令牌");
  assert.match(css, /animation:[^;]*rt-tip-in[^;]*var\(--dur-hover\)/, "rt-tip-in 属悬停级，应走 --dur-hover");
});

test("浮层圆角引用母版档位（2026-12-19 收编），不写字面像素", () => {
  assert.match(css, /\.info-popover\s*\{[^}]*border-radius:\s*var\(--radius-8\)/s,
    "8px 已登记进母版 --radius-8；写字面量等于绕开闸门 radius-band");
  assert.match(css, /\.row-cmp \.cmp-canvas\s*\{[^}]*border-radius:\s*var\(--radius-7\)/s, "行内画布圆角同样走档位");
});
