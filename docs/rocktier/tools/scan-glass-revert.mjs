// 玻璃令牌回退扫描器 —— scope-aware
//
// 母版 docs/rocktier/glass.css 是玻璃体系的唯一真源。
// 判据三条：
//   ① 每个产品必须有 glass.css，且其中母版的每个令牌都存在；
//   ② glass.css 里不允许出现与母版不同的值（那就是漂移）；
//   ③ 全局作用域（:root / [data-theme="light"|"sepia"|"contrast"]）里
//      不允许重定义母版的玻璃令牌 —— 那会把 glass.css 静默盖掉。
//
// 为什么要有这一道（2026-11-29）：
//   glass.css 在 2026-11-15 立稿时就有「母版 + 8 份副本逐字节一致」的
//   口头纪律（ocr/index.html 里甚至写着「与七款逐字节一致」），但**没有
//   任何脚本守着**。tokens.css 早有 scan-token-revert，玻璃一直靠人眼。
//   与此同时 Markdown 把玻璃令牌内联在 app.css 里，是「参考实现」；
//   于是「8 份副本」实际是「7 份文件 + 1 段内联」。这套结构下谁改了
//   哪个令牌，没有任何判据能发现 —— 本次把它收成 8 份文件 + 一道闸门。
//
// 与 scan-token-revert 的分工：
//   scan-token-revert 管 tokens.css（L0 通用令牌）
//   本脚本            管 glass.css（玻璃材质令牌）
//   两者都不管组件内部的局部覆写（.foo { --glass-blur: 10px } 是合法的
//   按组件调参，只在 :root / [data-theme] 这种全局作用域里才算回退）。
//
// 用法: node scan-glass-revert.mjs <familyRoot>
// 退出码 0 = 无漂移；1 = 有

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, relative } from "node:path";

const root = process.argv[2] || ".";
const MASTER = join(root, "docs", "rocktier", "glass.css");

/* 产品 id → 旧家族目录名。必须与 family-gate.mjs 的 LEGACY_DIRS 及各闸门
   内的 REPOS 表完全一致 —— 名字对不上，闸门会认为「这款产品不存在」并
   静默跳过，那比报红更坏。 */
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

/* glass.css 在产品里的两种落位：src/styles/ 与 ui/styles/（OCR 无 src 层）。 */
const GLASS_CANDIDATES = ["src/styles/glass.css", "ui/styles/glass.css"];

const resolveRepo = (rel) => {
  const base = join(root, rel);
  if (!existsSync(base) || existsSync(join(base, ".git"))) return rel;
  try {
    for (const e of readdirSync(base, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const child = join(rel, e.name);
      if (existsSync(join(root, child, ".git"))) return child;
    }
  } catch { /* 目录不可读：退回原路径 */ }
  return rel;
};

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");

/* 归一化：抹掉纯排版差异，只留语义差异。
   rgba(255,255,255,0.03) === rgba(255, 255, 255, 0.03)
   #fff === #ffffff、0.10 === 0.1 === .50 === 0.5 */
const norm = (v) => {
  let s = v.replace(/\s+/g, "").toLowerCase();
  s = s.replace(/#([0-9a-f])\1([0-9a-f])\2([0-9a-f])\3\b/g, "#$1$2$3");
  s = s.replace(/(^|[^0-9a-z.])(\d+)\.(\d+)(?![0-9a-z])/g, (_, pre, int, frac) => {
    const t = frac.replace(/0+$/, "");
    return t ? `${pre}${int}.${t}` : `${pre}${int}`;
  });
  return s;
};

/* 抓全局作用域的令牌块。scope 保留原始选择器，便于报错定位。
   2026-11-29：选择器可以是**列表**。旧正则只认「单个选择器紧跟 {」，
   于是母版 glass.css 一改成 `[data-theme="light"], [data-theme="sepia"],
   [data-theme="contrast"] {`（三档共用浅色材质）就整块匹配错乱：
   它只抓到列表最后一项，把浅色材质记到了 contrast 名下，8 个令牌当场报漂移。
   现在先抓整段选择器文本，含 light 的一律归入浅色作用域。 */
function blocks(css) {
  const out = [];
  const re = /([^{}@;]+)\{/g;
  let m;
  while ((m = re.exec(css))) {
    const head = m[1].replace(/\s+/g, " ").trim();
    if (!/(:root|\[data-theme=)/.test(head)) continue;
    let depth = 1;
    let i = re.lastIndex;
    while (i < css.length && depth > 0) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
      i++;
    }
    const body = css.slice(re.lastIndex, i - 1);
    const tokens = new Map();
    for (const t of body.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)) {
      tokens.set(t[1], t[2].replace(/\s+/g, " ").trim());
    }
    const scope = head.includes('"light"') ? '[data-theme="light"]' : head;
    out.push({ scope, tokens, start: m.index });
    re.lastIndex = i;
  }
  return out;
}

const masterCss = stripComments(readFileSync(MASTER, "utf8"));
const MB = blocks(masterCss);
const master = new Map();
for (const b of MB) for (const [k, v] of b.tokens) master.set(k, v);
/* light / 扩展主题块里可能覆写部分令牌，比对时按「该块的值」优先。
   这里只用来做「缺不缺」的全集判断。 */
const masterScopeValues = new Map(MB.map((b) => [b.scope, b.tokens]));

console.log(
  `母版 ${MASTER}  ${master.size} 令牌 / ${MB.length} 个全局作用域块\n`,
);

function trackedStyleFiles(dir) {
  let out;
  try {
    out = execFileSync("git", ["-C", dir, "ls-files", "-z"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return { files: walk(dir), tracked: false };
  }
  const files = out
    .split("\0")
    .filter(Boolean)
    .filter((p) => /\.(css|html|svelte)$/.test(p))
    .filter((p) => !/(^|\/)design\//.test(p) && !/\.mock\.html$/.test(p))
    .map((p) => join(dir, p));
  return { files, tracked: true };
}

function walk(dir, acc = []) {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === "dist" || e === "target" || e === ".git") continue;
    const p = join(dir, e);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(p, acc);
    else if (/\.(css|html|svelte)$/.test(e)) acc.push(p);
  }
  return acc;
}

let total = 0;
const report = [];

/* 布局兼容：农场里产品叫旧目录名（`Rocktier PDF`），monorepo 里叫 `apps/pdf`。
   两种都认 —— 否则在仓根直接跑会一台产品都找不到，然后「0 处漂移」全绿，
   那是最坏的一种绿（闸门自己的注释里已经踩过这个坑）。找不到就报红，不跳过。 */
const missingProducts = [];
const productDir = (id, rel) => {
  for (const p of [rel, join("apps", id)]) {
    const d = join(root, p);
    if (existsSync(d)) return d;
  }
  missingProducts.push(`${id}（找过 ${rel} 与 apps/${id}）`);
  return null;
};

for (const [id, rel] of Object.entries(REPOS)) {
  const dir = productDir(id, rel);
  if (!dir) continue;
  const glassPath = GLASS_CANDIDATES.map((p) => join(dir, p)).find((p) => existsSync(p));
  if (!glassPath) {
    report.push({ id, file: "-", line: 0, kind: "缺文件", scope: "-", diffs: [{ k: "glass.css", prod: "不存在", master: "必须有" }] });
    total += 1;
    continue;
  }

  /* ① ② 值一致 + 令牌齐全 */
  const css = stripComments(readFileSync(glassPath, "utf8"));
  const bs = blocks(css);
  const seen = new Set();
  const diffs = [];
  for (const b of bs) {
    for (const [k, v] of b.tokens) {
      if (!master.has(k)) continue; // 产品私有令牌，不在本检查范围
      seen.add(k);
      const ref = (masterScopeValues.get(b.scope) || master).get(k) ?? master.get(k);
      if (norm(ref) === norm(v)) continue;
      diffs.push({ k, prod: v, master: ref, scope: b.scope });
    }
  }
  /* light 块允许省略（继承 :root），但 :root 必须齐全 */
  const absent = [...master.keys()].filter((k) => !seen.has(k));
  if (absent.length) {
    diffs.push({ k: absent.join(", "), prod: "缺失", master: "母版均有定义" });
  }
  if (diffs.length) {
    report.push({ id, file: relative(dir, glassPath).replace(/\\/g, "/"), line: 0, kind: "值漂移/缺失", scope: "-", diffs });
    total += diffs.length;
  }

  /* ③ glass.css 之外不许在全局作用域重定义 */
  let files;
  let tracked = true;
  try {
    ({ files, tracked } = trackedStyleFiles(dir));
  } catch {
    continue;
  }
  if (!tracked) console.log(`  ⚠ ${id.padEnd(11)} 不是 git 仓，已退回目录递归`);
  for (const f of files) {
    if (f === glassPath) continue;
    const relf = relative(dir, f).replace(/\\/g, "/");
    if (relf.endsWith("tokens.css")) continue; // L0 母版副本，scan-token-revert 管
    const c = stripComments(readFileSync(f, "utf8"));
    for (const b of blocks(c)) {
      const d = [];
      for (const [k, v] of b.tokens) {
        if (!master.has(k)) continue;
        if (/^var\(/.test(v)) continue; // 引用，不算重定义
        d.push({ k, prod: v, master: master.get(k), scope: b.scope });
      }
      if (!d.length) continue;
      const line = c.slice(0, b.start).split("\n").length;
      report.push({ id, file: relf, line, kind: "全局重定义", scope: b.scope, diffs: d });
      total += d.length;
    }
  }
}

for (const r of report) {
  console.log(`${r.id}  ${r.file}${r.line ? ":" + r.line : ""}  [${r.kind}]  ${r.diffs.length} 处`);
  for (const d of r.diffs.slice(0, 8)) {
    console.log(`    ${d.k}${d.scope ? "  (" + d.scope + ")" : ""}`);
    console.log(`      产品: ${d.prod}`);
    console.log(`      母版: ${d.master}`);
  }
  if (r.diffs.length > 8) console.log(`    …另有 ${r.diffs.length - 8} 处`);
  console.log("");
}

if (missingProducts.length) {
  console.error(`✗ 找不到产品目录：${missingProducts.join("、")}`);
  process.exit(1);
}

console.log(`\n合计漂移 / 缺失 / 重定义 ${total} 处，分布于 ${report.length} 个位置`);
process.exit(total > 0 ? 1 : 0);
