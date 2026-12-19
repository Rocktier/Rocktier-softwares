// §二-2 ②「行内 Before/After」（Pic2WebP）的接线判据：分割逻辑只许有一份，
// 行内面板不许塌成 0 高，双击放大这条老路必须还活着。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "..", p), "utf8").replace(/\r\n/g, "\n");

const html = read("src/index.html");
const app = read("src/app.js");
const cmp = read("src/compare.js");
const css = read("src/styles/macos.css");
const i18n = read("src/i18n.js");

const en = i18n.slice(i18n.indexOf("  en: {"), i18n.indexOf("  zh: {"));
const zh = i18n.slice(i18n.indexOf("  zh: {"));

test("分割只有一份实现", () => {
  assert.equal((cmp.match(/clipPath/g) ?? []).length, 1,
    `clipPath 出现 ${ (cmp.match(/clipPath/g) ?? []).length } 处 —— 两份裁切迟早各自漂移`);
  assert.equal((cmp.match(/mountPair\(/g) ?? []).length, 3, "浮层与行内应各自调一次 mountPair");
  assert.match(cmp, /return \{ open: modal\.open, inline: setupInline\(\{ getFile \}\) \};/,
    "initCompare 没把行内那份交出去");
  assert.match(cmp, /const can = \(p\) => isTauri\(\) && !!getFile\?\.\(p\)\?\.outputPath;/,
    "没产物的瓦片必须先问一句，别开一个空框");
});

test("行内面板在网格之上，且画布有自身高度", () => {
  const inline = html.indexOf('id="cmp-inline"');
  assert.notEqual(inline, -1, "没有行内对比面板");
  assert.ok(inline < html.indexOf('id="file-list"'), "面板要排在网格上方，插到底下等于没有");
  assert.match(html, /class="cmp-inline" id="cmp-inline" hidden/, "面板默认必须收起");
  for (const id of ["cmpi-before", "cmpi-after", "cmpi-range", "cmpi-name", "cmpi-close"]) {
    assert.ok(html.includes(`id="${id}"`), `行内面板缺 ${id}`);
  }
  // .cmp-canvas 是 height:100%，在自适应高的父级里会塌成 0——图直接看不见
  assert.match(css, /\.cmp-inline \.cmp-canvas \{ height: /, "行内画布没自身高度");
  assert.match(css, /\.cmp-inline\[hidden\] \{ display: none; \}/, ".cmp-inline 没有 hidden 兜底");
});

test("单击展开、双击仍放大，两者不打架", () => {
  assert.match(app, /const tile = e\.target\.closest\("\.file-item"\);/, "单击没有分派到瓦片");
  assert.match(app, /tileClickTimer = setTimeout\(\(\) => \{\n      tileClickTimer = null;\n      void toggleTileCompare\(path\);/,
    "单击没有延迟一拍 —— 双击的第一次点击会先把面板关掉");
  const dbl = app.slice(app.indexOf('addEventListener("dblclick"'));
  assert.match(dbl.slice(0, 600), /clearTimeout\(tileClickTimer\)/, "双击没取消待处理的单击");
  assert.match(dbl.slice(0, 600), /compare\.open\(path\);/, "双击放大这条路被改断了");
  assert.match(dbl.slice(0, 600), /void showTileCompare\(path\);/,
    "双击只放大不选中：关掉浮层后眼前什么都没有了");
});

test("面板与选中环同生同灭", () => {
  assert.match(app, /cmpPath = shown \? path : null;\n  markSelectedTile\(\);/,
    "toggle 之后没同步选中环");
  assert.match(app, /if \(cmpPath && !files\.find\(\(f\) => f\.path === cmpPath && f\.outputPath\)\) \{\n    cmpPath = null;\n    inlineCompare\?\.hide\(\);/,
    "那张图没了面板还留着 —— 会变成指向不存在文件的幽灵");
  assert.match(app, /cmpPath = null;\n  inlineCompare\?\.hide\(\);/, "清空列表没收起面板");
});

test("对比标签两语齐备，浮层不再写死英文", () => {
  for (const k of ["cmp-before", "cmp-after", "cmp-split", "cmp-inline-hint", "cmp-inline-close"]) {
    assert.equal((en.match(new RegExp(`"${k}":`)) ?? []).length, 1, `en 缺 ${k}`);
    assert.equal((zh.match(new RegExp(`"${k}":`)) ?? []).length, 1, `zh 缺 ${k}`);
  }
  assert.doesNotMatch(html, /class="cmp-label cmp-label-left">Before</, "浮层标签仍是英文字面量");
  assert.match(html, /id="cmp-range"[^>]*data-i18n-aria="cmp-split"/, "浮层滑杆没走同一套文案");
});
/* ── 2026-12-19 视觉轮：分割线做成可见把手 ──
   把手是纯装饰，位置只能来自 setSplit 写下的 --split。这条链路一旦断（滑杆的
   父级不是画布、或分割线改了定位宿主），拖把时裁切会动、白线不动。 */
test("--split 的宿主就是分割线的定位祖先", () => {
  assert.match(cmp, /range\.parentElement\?\.style\.setProperty\("--split", `\$\{pct\}%`\)/,
    "setSplit 不再往滑杆的父级写 --split —— 浮层与行内的 DOM 结构一挪就静默失效");
  assert.match(cmp, /after\.style\.clipPath = `inset\(0 0 0 \$\{pct\}%\)`/, "同一个 pct 必须同时驱动裁切");
  for (const id of ["cmp-range", "cmpi-range"]) {
    const at = html.indexOf(`id="${id}"`);
    assert.notEqual(at, -1, `找不到 ${id}`);
    const canvas = html.lastIndexOf('class="cmp-canvas"', at);
    const divider = html.lastIndexOf('class="cmp-divider"', at);
    assert.ok(canvas !== -1 && divider > canvas, `${id} 与分割线不在同一个 .cmp-canvas 里`);
    assert.ok(divider < at, `${id}：分割线要在滑杆之前，DOM 顺序影响层叠`);
  }
});

test("分割线读 --split、有默认档，且不吃点击", () => {
  assert.match(css, /\.cmp-divider\s*\{[^}]*left:\s*var\(--split, 50%\)/s, "分割线没走 --split（或默认档被摘了）");
  assert.match(css, /\.cmp-divider\s*\{[^}]*pointer-events:\s*none/s, "白线拦住指针，滑杆就拖不动");
  assert.equal((html.match(/class="cmp-divider" aria-hidden="true"><span class="cmp-handle"/g) ?? []).length, 2,
    "浮层与行内两处画布都要有把手");
  const rm = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
  assert.ok(rm.includes(".cmp-handle"), "把手的缩放没进减动效名单");
});

test("分段控件圆角走母版档位，内档是同心推导", () => {
  assert.match(css, /\.seg-group\s*\{[^}]*border-radius:\s*var\(--radius-9\)/s, "凹槽外档没引用 --radius-9");
  assert.match(css, /\.seg-btn\s*\{[^}]*border-radius:\s*calc\(var\(--radius-9\) - 2\.5px\)/s,
    "滑块内档应由外档推导（内衬 2px + 描边半宽 0.5px），别写回 6.5px 字面量");
});
