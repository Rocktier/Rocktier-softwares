// 等宽数字闸门 —— 2026-12-04 立（计划 §三.5）
//
// 为什么要有这一道：
//   母版 tokens.css 早有一条「数字一律等宽」的规则，挂的是
//     .num / .status-bar / .file-path / .progress-value
//   但这四个类名是**规范里的名字，不是各款实际用的名字**。8 款里只有
//   markdown 与 write 的状态栏真叫 .status-bar；其余分别叫 .statusbar
//   （pdf / compressor / cad-viewer / ocr）、.bottombar（pic2webp），
//   还有的根本没有状态栏（journal 只在正文底下挂字数行）。
//   于是那条规则在 6 款里一条都选不中，数字照样按比例字宽排。
//
//   后果不是「丑」，是**抖**：进度条每帧刷新百分比，1 与 8 字宽不同，
//   整行横向呼吸；compressor 与 cad-viewer 用了 space-between 两端对齐，
//   数字一变右侧控件跟着挪；write 的目标进度牌是 translateX(-50%) 居中的，
//   宽度一变牌子整体横移。
//
//   所以这道闸门守的不是「有没有这条 CSS」，而是**每个会逐帧变化的数字
//   区域，各自有没有声明 tabular-nums**。表里每一行都是一个具体区域，
//   行不存在或声明丢了才会红；换类名、挪文件、拆成两条规则都仍然绿。
//
// 口径：
//   静态检查 CSS 源码，不渲染。查的是「该选择器的某条规则体里含
//   font-variant-numeric: tabular-nums」。CSS 允许把一条选择器写成多段，
//   因此取**并集**判定。
//
// 用法: node tabular-nums.mjs <familyRoot> [--self-test]

import { readFileSync, existsSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] || ".";
const selfTest = process.argv.includes("--self-test");

/* 每个条目 = 一个「会逐帧变数字」的界面区域。
   why 写的是这个数字为什么会变 —— 半年后有人想删掉某条时，得先能回答它。 */
const TARGETS = [
  // ── PDF：状态栏「第 3 / 12 页 · 125% · 2.4 MB」 ──
  { app: "pdf", file: "src/styles/app.css", sel: ".statusbar", why: "页码·缩放·文件大小" },
  { app: "pdf", file: "src/styles/app.css", sel: ".mono", why: "查找栏命中计数 3 / 12" },
  { app: "pdf", file: "src/styles/app.css", sel: ".redactbar-count", why: "已框选 N 处" },
  // ── Markdown：状态栏「1,240 字 · 36 行 · 约 5 分钟」 ──
  { app: "markdown", file: "src/styles/app.css", sel: ".status-bar .mono", why: "字数·行数·阅读时长" },
  { app: "markdown", file: "src/styles/app.css", sel: ".pane-head .mono", why: "预览面板度量" },
  // ── Write：状态栏字数 + 目标进度牌 ──
  { app: "write", file: "src/styles/app.css", sel: ".status-item.mono", why: "字数" },
  { app: "write", file: "src/styles/app.css", sel: ".goalbar-head", why: "目标进度百分比" },
  // ── Journal：正文底部的字数行（本款没有状态栏）──
  { app: "journal", file: "src/styles/global.css", sel: ".editor-wordcount", why: "字数·字符数" },
  // ── Compressor：队列里的压缩前后与压缩率 ──
  { app: "compressor", file: "src/styles.css", sel: ".statusbar", why: "n/m 个文件 · 省 x MB" },
  { app: "compressor", file: "src/styles.css", sel: ".size", why: "压缩前后体积" },
  { app: "compressor", file: "src/styles.css", sel: ".savepct", why: "压缩率 -62%" },
  { app: "compressor", file: "src/styles.css", sel: ".rs-flow", why: "本轮总览：原始 → 输出 → 百分比" },
  { app: "compressor", file: "src/styles.css", sel: ".rs-time", why: "本轮耗时" },
  // ── CAD：状态栏坐标 + 图层面板条目数 ──
  { app: "cad-viewer", file: "src/app.css", sel: ".statusbar", why: "光标坐标·缩放" },
  { app: "cad-viewer", file: "src/app.css", sel: ".panel-title .count", why: "面板条目数" },
  // ── OCR：状态栏进度 + 段落统计（CSS 写在 index.html 的 <style> 里）──
  { app: "ocr", file: "ui/index.html", sel: ".statusbar", why: "识别进度" },
  { app: "ocr", file: "ui/index.html", sel: ".stat dd", why: "段落/字数统计" },
  // ── Pic2WebP：底栏「3/8 · 已省 1.2MB · 12.4s」+ 每张卡片的大小 ──
  { app: "pic2webp", file: "src/styles/macos.css", sel: ".bottombar", why: "n/8 · 已省 · 耗时" },
  { app: "pic2webp", file: "src/styles/macos.css", sel: ".file-size", why: "单张体积" },
];

/* 两种根都要能跑：仓根是 apps/<id>/，农场是 <产品名>/ 软链（与 family-gate
   建农场时的命名一致）。判据本身不关心在哪跑，只认文件在不在。 */
const LEGACY = {
  pdf: "Rocktier PDF",
  markdown: "Rocktier MD",
  write: "Rocktier Write",
  pic2webp: "Rocktier Pic2Webp",
  "cad-viewer": "Rocktier CAD Viewer",
  ocr: "Rocktier OCR",
  journal: "Rocktier-Journal",
  compressor: "Rocktier-Compressor",
};
const read = (app, file) => {
  for (const base of [join("apps", app), LEGACY[app]]) {
    if (!base) continue;
    const abs = join(root, base, file);
    if (existsSync(abs)) return readFileSync(abs, "utf8");
  }
  return null;
};

/* 把 CSS 切成 [selector, body] 对。够用即可：不解析 @media 嵌套的层级，
   只取最内层 `选择器 { 属性 }` —— 本项目全部 CSS 都是这种形状。 */
function rules(css) {
  /* 先剥注释：注释里没有花括号但会粘在下一个选择器前面，
     使注释文字粘在 `.statusbar` 前面，变成一整串选择器，匹配不上。
     2026-12-04 首版就栽在这 —— 7 条本来已合规的区域全报红。 */
  css = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) {
    const sel = m[1].trim().replace(/\s+/g, " ");
    if (!sel || sel.startsWith("@")) continue;
    out.push([sel, m[2]]);
  }
  return out;
}

/* 选择器匹配：把选择器按逗号拆开，逐个与目标做「规范化后相等」比较。
   不做完整选择器引擎 —— 目标是精确写死的类名，相等就够。 */
function hasTabular(css, target) {
  const want = target.replace(/\s+/g, " ").trim();
  for (const [sel, body] of rules(css)) {
    for (const one of sel.split(",")) {
      if (one.trim().replace(/\s+/g, " ") !== want) continue;
      if (/font-variant-numeric\s*:\s*[^;]*tabular-nums/.test(body)) return true;
    }
  }
  return false;
}

function run() {
  const cache = new Map();
  const problems = [];
  for (const t of TARGETS) {
    if (!cache.has(t.app + "|" + t.file)) {
      cache.set(t.app + "|" + t.file, read(t.app, t.file));
    }
    const css = cache.get(t.app + "|" + t.file);
    if (css === null) {
      problems.push(`${t.app}：找不到 ${t.file}`);
      continue;
    }
    if (!hasTabular(css, t.sel)) {
      problems.push(`${t.app}  ${t.sel}  —— ${t.why}`);
    }
  }
  return problems;
}

if (selfTest) {
  /* 正反对照：先确认现在全绿，再去掉一处声明、确认它红，最后还原。 */
  const before = run();
  if (before.length) {
    console.error("自检失败：当前就不是全绿，无法验证判据灵敏度");
    for (const p of before) console.error("  " + p);
    process.exit(1);
  }
  const victim = join(root, "apps", "compressor", "src", "styles.css");
  const orig = readFileSync(victim, "utf8");
  /* 只摘掉 .savepct 那条里的声明，别的规则不动 */
  const broken = orig.replace(
    /(\.savepct\s*\{[^}]*?)font-variant-numeric:\s*tabular-nums;/,
    "$1",
  );
  if (broken === orig) {
    console.error("自检失败：没能摘掉 .savepct 的声明，判据可能匹配不到真实写法");
    process.exit(1);
  }
  writeFileSync(victim, broken);
  const after = run();
  writeFileSync(victim, orig);
  if (!after.some((p) => p.includes("compressor") && p.includes(".savepct"))) {
    console.error("自检失败：摘掉声明后判据没红");
    process.exit(1);
  }
  console.log(`自检通过：${TARGETS.length} 条全绿；摘掉 .savepct 的声明后正确报红。`);
  process.exit(0);
}

const problems = run();
if (problems.length) {
  console.error(`等宽数字（计划 §三.5）：${problems.length} 处缺失\n`);
  for (const p of problems) console.error("  ✗ " + p);
  console.error(
    "\n修法：给该选择器的规则体加一行 `font-variant-numeric: tabular-nums;`。\n" +
      "若这个区域确实不显示会变的数字（例如改成了纯文字说明），\n" +
      "请从本文件的 TARGETS 里删掉这一行，并在提交信息里说明理由 ——\n" +
      "同时删掉注释比留着一条永远红的判据好。",
  );
  process.exit(1);
}
console.log(`等宽数字：${TARGETS.length}/${TARGETS.length} 全绿`);
