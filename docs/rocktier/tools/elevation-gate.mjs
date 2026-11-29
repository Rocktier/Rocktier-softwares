// Elevation 闸门 —— 2026-11-29 立（R4）
//
// 为什么要有这一道：
//   Elevation 的形状早在 compressor 试点时就定下了（UI 规范 v2.2 §2.3 / D-71）：
//   浅色档靠三层淡阴影分层，**深色档四档阴影全部 none**，层级改由 1px
//   `--elev-border` 表达。可 2026-11-29 全仓一扫，这条契约只有 compressor
//   自己在守 —— 其余 7 款把模态阴影写死成 `0 12px 40px rgba(0,0,0,.38)`，
//   深色档看着没错（本来就被盖住），浅色档就是一块压在纸上的黑板。
//
//   所以这道闸门不检查「有没有用某个令牌」，只检查三件会真出事的：
//     ① 选中态不能只有阴影。深色档阴影归零之后，靠阴影表达选中的控件
//        会变成「看不出选了什么」。任何含 box-shadow 的选中态规则块，
//        必须同时有背景 / 边框 / 颜色 / 字重 / 描边中至少一条。
//     ② 大阴影必须走令牌。字面量 `rgba(0,0,0,·)` 且模糊半径 ≥20px 的
//        box-shadow，一律判红 —— 它不随主题变化，浅色档必然过重。
//        走 `--glass-shadow`（玻璃）或 `--elev-*`（非玻璃面）都可以。
//     ③ 母版的档位契约不能反。深色块（`:root` / dark）的 `--elev-raised`、
//        `--elev-floating`、`--elev-overlay` 必须是 `none`；浅色块必须不是 none。
//        这条防的是「哪天有人觉得深色档太扁，给加回去」——那会让选中态与
//        层级语义同时失效。
//
// 判据 ①②作用于 8 款产品的样式（含内联 <style>），③ 只作用于 tokens.css 母版。
// 负对照由 --self-test 提供：三类违规各造一份合成样本，必须全部报红。
//
// 用法: node elevation-gate.mjs <familyRoot> [--self-test]
// 退出码 0 = 全过；1 = 有违规（或负对照没红）

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.argv[2] || ".";
const selfTest = process.argv.includes("--self-test");

const REPOS = {
  pdf: "Rocktier PDF",
  markdown: "Rocktier MD",
  write: "Rocktier Write",
  pic2webp: "Rocktier Pic2Webp",
  "cad-viewer": "Rocktier CAD Viewer",
  ocr: "Rocktier OCR",
  journal: "Rocktier-Journal",
  compressor: "Rocktier-Compressor",
};

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");

/* 选中态选择器。只认真正表达「选中」的四种写法：
   aria-selected / aria-pressed / aria-current 为 true，以及 .selected 类。
   不认 .active / .on —— 这两个词在本仓被大量用于「播放中」「开关打开」，
   误报会把闸门变成噪音。 */
const SELECTION_RE =
  /(?:aria-selected|aria-pressed|aria-current)\s*=\s*["']?true|\.is-selected\b|\.selected\b/;

/* 非阴影通道：只要命中任意一条，选中就有第二种可感知的信号。 */
const NON_SHADOW_CHANNEL =
  /(?:^|[\s;{])(background|background-color|border|border-color|border-left|border-left-color|color|font-weight|outline|outline-color|text-decoration|filter|opacity|box-inset)\s*:/;

/**
 * ① 选中态不得只靠阴影。
 * 返回 [{ selector, detail }]。
 */
export function auditSelection(css) {
  const bad = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = ruleRe.exec(css))) {
    const selector = m[1].trim();
    const body = m[2];
    if (!SELECTION_RE.test(selector)) continue;
    if (!/box-shadow\s*:/.test(body)) continue;
    // 去掉 box-shadow 那条声明后再找别的通道：inset 阴影也算阴影，不算通道。
    const withoutShadow = body.replace(/box-shadow\s*:[^;]*;?/g, "");
    if (NON_SHADOW_CHANNEL.test(withoutShadow)) continue;
    bad.push({ selector: selector.replace(/\s+/g, " ").slice(0, 70), detail: "只有 box-shadow，没有第二通道" });
  }
  return bad;
}

/**
 * ② 大阴影必须走令牌。
 * 字面量 rgba(0,0,0,·) + 模糊半径 ≥20px 即为违规。
 * 返回 [{ value, blur }]。
 */
export function auditLiteralShadows(css) {
  const bad = [];
  const declRe = /box-shadow\s*:([^;{}]*)[;}]/g;
  let m;
  while ((m = declRe.exec(css))) {
    const value = m[1].trim();
    if (!/rgba\(\s*0\s*,\s*0\s*,\s*0/.test(value)) continue;
    // 取所有长度值里最大的那个当模糊半径近似：`0 12px 40px` 的 40px 就是它。
    const lens = [...value.matchAll(/(\d+(?:\.\d+)?)px/g)].map((x) => parseFloat(x[1]));
    const blur = lens.length ? Math.max(...lens) : 0;
    if (blur >= 20) bad.push({ value: value.replace(/\s+/g, " ").slice(0, 90), blur });
  }
  return bad;
}

/**
 * ④ 焦点环单一来源（R7）：outline 不得直接用 --accent。
 *
 * 为什么归在这道闸门：焦点环和 elevation 是同一件事的两面 —— 都是「用视觉
 * 通道表达状态」。--focus-ring 是随主题走的一档（深色 .80 / 浅色 .85 的
 * 半透 accent），直接用 --accent 会得到一块比设计意图更扎眼的实色边。
 * 两者混用最糟：同一屏上有的控件描边深、有的浅，用户会以为深的那圈更重要。
 */
export function auditFocus(css) {
  const bad = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = ruleRe.exec(css))) {
    // 只看焦点相关规则：拖放悬停也会画 outline，那是另一套语义（虚线 accent），
    // 不归焦点环管 —— 早先不分选择器一律判红，把 pic2webp 的折叠框误伤了。
    if (!/:focus/.test(m[1])) continue;
    const declRe = /outline\s*:([^;{}]*)[;}]/g;
    let d;
    while ((d = declRe.exec(m[2]))) {
      const value = d[1].trim();
      if (!/var\(--accent\)/.test(value)) continue;
      if (/var\(--focus-ring\)/.test(value)) continue;
      bad.push(value.replace(/\s+/g, " ").slice(0, 70));
    }
  }
  return bad;
}

/**
 * ③ 母版档位契约：深色 none、浅色非 none。
 * 返回 [{ theme, token, value }]。
 */
export function auditMaster(masterCss) {
  const css = stripComments(masterCss);
  const bad = [];
  const blocks = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) {
    const sel = m[1].trim();
    if (!/^:root|data-theme/.test(sel)) continue;
    blocks.push({ sel, body: m[2] });
  }
  const TOKENS = ["--elev-raised", "--elev-floating", "--elev-overlay"];
  const readTok = (body, tok) => {
    const r = new RegExp(`${tok}\\s*:\\s*([^;]+);`);
    const hit = body.match(r);
    return hit ? hit[1].trim() : null;
  };
  for (const b of blocks) {
    const isDark = /:root|dark/.test(b.sel) && !/light|paper|contrast/.test(b.sel);
    const isLight = /light/.test(b.sel) && !/contrast/.test(b.sel);
    if (!isDark && !isLight) continue;
    for (const tok of TOKENS) {
      const v = readTok(b.body, tok);
      if (v == null) continue; // 缺令牌由 token-revert / contrast 闸门管
      if (isDark && v !== "none") bad.push({ theme: "dark", token: tok, value: v });
      if (isLight && v === "none") bad.push({ theme: "light", token: tok, value: v });
    }
  }
  return bad;
}

/* ---------- 遍历产品的样式文件 ---------- */

/* design/ 下是设计稿快照（静态 HTML），不是出厂样式：写成什么都进不了安装包，
   拿它判红只会逼人去改一张参考图。docs/ 与 website/ 同理。 */
const DOC_PAGE_RE = /(^|\/)(docs|website|design)\//;

function styleFiles(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "target") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) styleFiles(p, base, out);
    else if (/\.(css|svelte|html)$/.test(name)) {
      // 相对路径必须以**产品根**为基准算：递归到 design/ 这一层再 relative，
      // 得到的是 "toolbar-redesign.html"，前缀没了，排除规则就形同虚设。
      const rel = relative(base, p).replace(/\\/g, "/");
      if (!DOC_PAGE_RE.test(rel)) out.push(p);
    }
  }
  return out;
}

/* ---------- 负对照 ---------- */

if (selfTest) {
  let broken = 0;
  const expect = (name, cond) => {
    if (!cond) {
      console.error(`✗ self-test 失败：${name}`);
      broken += 1;
    }
  };

  // ① 纯阴影选中必须红；带背景的选中必须绿
  expect(
    "选中态只有阴影应当报红",
    auditSelection(".row.selected { box-shadow: 0 0 0 2px red; }").length === 1,
  );
  expect(
    "选中态带背景应当通过",
    auditSelection(".row.selected { background: var(--accent-muted); box-shadow: 0 0 0 2px red; }").length === 0,
  );
  expect(
    "aria-pressed 纯阴影应当报红",
    auditSelection('.tool[aria-pressed="true"] { box-shadow: inset 0 0 0 1px red; }').length === 1,
  );

  // ② 大字面量阴影必须红；走令牌必须绿
  expect(
    "20px 以上字面量阴影应当报红",
    auditLiteralShadows(".modal { box-shadow: 0 12px 40px rgba(0, 0, 0, 0.38); }").length === 1,
  );
  expect(
    "走令牌的阴影应当通过",
    auditLiteralShadows(".modal { box-shadow: var(--glass-shadow); }").length === 0,
  );
  expect(
    "小字面量阴影（<20px）允许",
    auditLiteralShadows(".row { box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04); }").length === 0,
  );

  // ③ 深色给阴影、浅色归零，都要红
  expect(
    "深色档电梯不为 none 应当报红",
    auditMaster(':root { --elev-raised: 0 1px 2px rgba(0,0,0,.1); }').length === 1,
  );
  expect(
    "浅色档电梯为 none 应当报红",
    auditMaster('[data-theme="light"] { --elev-raised: none; }').length === 1,
  );
  expect(
    "合规母版应当通过",
    auditMaster(':root { --elev-raised: none; } [data-theme="light"] { --elev-raised: 0 1px 2px rgba(0,0,0,.04); }')
      .length === 0,
  );

  // ④ 焦点环走 --accent 必须红；走 --focus-ring 必须绿
  expect("焦点环用 --accent 应当报红", auditFocus(':focus-visible { outline: 2px solid var(--accent); }').length === 1);
  expect(
    "焦点环用 --focus-ring 应当通过",
    auditFocus(':focus-visible { outline: 2px solid var(--focus-ring); }').length === 0,
  );

  if (broken) {
    console.error(`\n负对照 ${broken} 处失败 —— 判据本身不可信`);
    process.exit(1);
  }
  console.log("负对照 11 条全部按预期（判据有效）");
  process.exit(0);
}

/* ---------- 正式检查 ---------- */

let fails = 0;
const rows = [];

for (const [id, rel] of Object.entries(REPOS)) {
  // 农场里是历史目录名，仓里是 apps/<id>：两种都要认，否则在仓根直跑就全军覆没。
  const dir = [join(root, rel), join(root, "apps", id)].find((p) => existsSync(p));
  if (!dir) {
    console.log(`✗ ${id}：找不到产品目录 ${rel}`);
    fails += 1;
    continue;
  }
  const selBad = [];
  const litBad = [];
  const focusBad = [];
  for (const f of styleFiles(dir)) {
    if (/(^|\/)tokens\.css$/.test(f)) continue; // 母版镜像：令牌定义处，另由判据③管
    const css = stripComments(readFileSync(f, "utf8"));
    const relPath = relative(dir, f).replace(/\\/g, "/");
    for (const b of auditSelection(css)) selBad.push(`${relPath}  ${b.selector}  ${b.detail}`);
    for (const b of auditLiteralShadows(css)) litBad.push(`${relPath}  ${b.value}（模糊 ${b.blur}px）`);
    for (const b of auditFocus(css)) focusBad.push(`${relPath}  outline: ${b}`);
  }
  rows.push({ id, selBad, litBad, focusBad });
  fails += selBad.length + litBad.length + focusBad.length;
}

/* ③ 母版 */
const masterPath = join(root, "docs", "rocktier", "tokens.css");
let masterBad = [];
if (!existsSync(masterPath)) {
  console.log(`✗ 找不到母版 ${masterPath}`);
  fails += 1;
} else {
  masterBad = auditMaster(readFileSync(masterPath, "utf8"));
  fails += masterBad.length;
}

console.log("Elevation 语义");
for (const r of rows) {
  const ok = r.selBad.length === 0 && r.litBad.length === 0 && r.focusBad.length === 0;
  console.log(`  ${ok ? "✓" : "✗"} ${r.id}`);
  for (const s of r.selBad) console.log(`      选中态  ${s}`);
  for (const s of r.litBad) console.log(`      字面阴影  ${s}`);
  for (const s of r.focusBad) console.log(`      焦点环  ${s}`);
}
console.log(`  ${masterBad.length === 0 ? "✓" : "✗"} 母版档位契约`);
for (const b of masterBad) console.log(`      ${b.theme} 档 ${b.token} = ${b.value}`);

console.log(`\n合计问题 ${fails} 处`);
process.exit(fails > 0 ? 1 : 0);
