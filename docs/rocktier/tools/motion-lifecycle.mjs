// 动效生命周期闸门 —— 2026-11-29 立（R0 建脚本，R1 接线）
//
// 为什么要有这一道：
//   家族有 `--dur-*` 四档时长与 `--ease`，但 2026-11-29 全仓实测：
//   `--dur-enter` 只用过 1 处、`--dur-exit` **0 处**。也就是说对话框、
//   抽屉、toast 这些浮层**没有任何进入/离开编排**，直接出现直接消失。
//   时长令牌在那儿摆着，没人用 —— 这种「规范写了但没落地」的事，
//   只有判据能盯住。
//
// 判据五条（全部为硬 FAIL）：
//   ① 每款产品至少在组件层用到一次 `--dur-enter` 与一次 `--dur-exit`
//      （证明浮层有生命周期，不是瞬间切换）；
//      ⚠ 口径说明（2026-11-29 立判据时如实记录）：`--dur-exit` 只有挂在
//      「留在 DOM 里切类」的浮层上才真的播得出来（如 pic2webp 的
//      `.ql-overlay.open`、三款 React 应用的 `.toast.rt-leaving`）。
//      条件渲染的浮层卸载即消失，CSS 没有下一帧可用。首次落地时真正吃到
//      退出动画的是 pdf / write / markdown 的 toast 与 pic2webp 的预览层；
//      cad-viewer / compressor / ocr / journal 的 `--dur-exit` 目前只存在于
//      家族块里，需要「保留挂载」的组件改造后才会生效（与 R7 的焦点归还
//      一起做）。本判据守的是「别把退出支持删掉」，不是「每款都已生效」。
//   ② 禁止 `transition: all` —— 会把不需要动的属性一起动，且无法审计；
//   ③ 禁止弹性/回弹曲线（`bounce` / `spring` / `elastic` 关键字）——
//      桌面工具用弹性动画会显轻浮，与家族气质冲突；
//   ④ 禁止整页滑入（`translateX(100%)` / `translate3d(...,100%...)`）——
//      文档类产品的内容替换不是幻灯片；
//   ⑤ 必须有 `@media (prefers-reduced-motion: reduce)` 兜底块，且块内
//      **不得**出现 `animation: none` —— 那会打断浮层的 `transitionend`，
//      让依赖它的状态机卡住（这是本项目已踩过的坑，不是理论风险）。
//
// 用法: node motion-lifecycle.mjs <familyRoot>
// 退出码 0 = 全过；1 = 有产品不达标

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, relative } from "node:path";

const root = process.argv[2] || ".";

/* 与 family-gate.mjs 的 LEGACY_DIRS 及各闸门 REPOS 表必须一致。 */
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

const productDir = (id, rel) => {
  for (const p of [rel, join("apps", id)]) {
    const d = join(root, p);
    if (existsSync(d)) return d;
  }
  return null;
};

function styleFiles(dir) {
  let out;
  try {
    out = execFileSync("git", ["-C", dir, "ls-files", "-z"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return walk(dir);
  }
  return out
    .split("\0")
    .filter(Boolean)
    .filter((p) => /\.(css|html|svelte)$/.test(p))
    .filter((p) => !/(^|\/)design\//.test(p) && !/\.mock\.html$/.test(p))
    .map((p) => join(dir, p));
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

let fails = 0;
const rows = [];
const missingProducts = [];

for (const [id, rel] of Object.entries(REPOS)) {
  const dir = productDir(id, rel);
  if (!dir) {
    missingProducts.push(id);
    continue;
  }

  /* 计数与规则②③④只看产品自己的样式表：tokens.css 是母版副本，里面既有
     --dur-* 的定义、也有全局 reduced-motion 兜底，混进去会重复计数。
     但规则⑤（兜底块是否存在）**必须**看 tokens.css —— 兜底本来就在那儿，
     2026-11-29 第一版把它排除了，于是把 pdf / write / markdown 误判成
     「缺兜底」。假红比漏红更坏：会诱使人去加重复的兜底块。 */
  const allFiles = styleFiles(dir);
  const files = allFiles.filter(
    (f) => !relative(dir, f).replace(/\\/g, "/").endsWith("tokens.css"),
  );
  let enter = 0;
  let exit = 0;
  const issues = [];

  /* 浮层生命周期类名 —— 只有这些元素上的 animation: none 才算风险：
     它们由状态机控制，animation:none 会让收尾事件永不派发。
     `.dot-live` / `.spinner` 这类**无限装饰动画**在 reduced-motion 下
     本来就该停，animation:none 是正确做法，不算问题。 */
  const LIFECYCLE =
    /\.(overlay|modal-mask|sidebar-overlay|license-overlay|update-overlay|recovery-overlay|modal|export-modal|license-modal|license-dialog|update-dialog|recent-popover|sheet|toast|drawer|sidebar-edge|ql-overlay)\b/;

  for (const f of files) {
    const relf = relative(dir, f).replace(/\\/g, "/");
    const raw = stripComments(readFileSync(f, "utf8"));
    const lines = raw.split("\n");

    enter += (raw.match(/var\(--dur-enter\)/g) || []).length;
    exit += (raw.match(/var\(--dur-exit\)/g) || []).length;

    lines.forEach((ln, i) => {
      const at = `${relf}:${i + 1}`;
      if (/transition(?:-property)?\s*:\s*all\b/.test(ln)) {
        issues.push({ rule: "②", at, detail: "transition: all" });
      }
      if (/\b(?:bounce|spring|elastic)\w*/i.test(ln)) {
        issues.push({ rule: "③", at, detail: `弹性曲线：${ln.trim().slice(0, 60)}` });
      }
      if (/translate(?:3d)?\(\s*(?:100%|100vw)/.test(ln)) {
        issues.push({ rule: "④", at, detail: `整页滑入：${ln.trim().slice(0, 60)}` });
      }
    });
  }

  /* ⑤ 兜底块本身要存在（含 tokens.css），且块内不许对生命周期元素 animation: none */
  const hasRm = allFiles.some((f) =>
    /@media\s*\([^)]*prefers-reduced-motion\s*:\s*reduce/.test(stripComments(readFileSync(f, "utf8"))),
  );
  for (const f of allFiles) {
    const relf = relative(dir, f).replace(/\\/g, "/");
    const raw = stripComments(readFileSync(f, "utf8"));
    const rmRe = /@media\s*\([^)]*prefers-reduced-motion\s*:\s*reduce[^)]*\)\s*\{/g;
    let m;
    while ((m = rmRe.exec(raw))) {
      let depth = 1;
      let i = rmRe.lastIndex;
      while (i < raw.length && depth > 0) {
        if (raw[i] === "{") depth++;
        else if (raw[i] === "}") depth--;
        i++;
      }
      const body = raw.slice(rmRe.lastIndex, i - 1);
      /* 逐条看「选择器 { animation: none }」，只挑生命周期元素 */
      for (const d of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/animation\s*:\s*none/.test(d[2])) continue;
        if (!LIFECYCLE.test(d[1])) continue;
        const lineNo = raw.slice(0, rmRe.lastIndex).split("\n").length;
        issues.push({
          rule: "⑤",
          at: `${relf}:${lineNo}`,
          detail: `reduced-motion 里对浮层用 animation: none（${d[1].trim().slice(0, 40)}）`,
        });
      }
    }
  }

  if (enter === 0) issues.push({ rule: "①", at: "-", detail: "未使用 --dur-enter（浮层没有入场编排）" });
  if (exit === 0) issues.push({ rule: "①", at: "-", detail: "未使用 --dur-exit（浮层没有离场编排）" });
  if (!hasRm) issues.push({ rule: "⑤", at: "-", detail: "缺 prefers-reduced-motion 兜底块" });

  /* ⑥ 按压反馈：每款至少一条 :active 规则带 --press-scale；
     且黑名单选择器上不许出现（缩放会让「拖不动/点不进」变成错觉）。 */
  let press = 0;
  const PRESS_BLACKLIST = /(input|textarea|canvas|\[draggable|scroll)/i;
  for (const f of files) {
    const relf = relative(dir, f).replace(/\\/g, "/");
    const raw = stripComments(readFileSync(f, "utf8"));
    for (const m of raw.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const sel = m[1];
      const body = m[2];
      if (!/var\(--press-scale\)/.test(body)) continue;
      if (!/:active/.test(sel)) {
        issues.push({ rule: "⑥", at: relf, detail: `--press-scale 没挂在 :active 上（${sel.trim().slice(0, 40)}）` });
        continue;
      }
      press += 1;
      if (PRESS_BLACKLIST.test(sel)) {
        issues.push({ rule: "⑥", at: relf, detail: `黑名单选择器上用了 press-scale（${sel.trim().slice(0, 40)}）` });
      }
    }
  }
  if (press === 0) issues.push({ rule: "⑥", at: "-", detail: "没有任何 :active 规则使用 --press-scale（无按压反馈）" });

  rows.push({ id, enter, exit, hasRm, issues });
  fails += issues.length;
}

if (missingProducts.length) {
  console.error(`✗ 找不到产品目录：${missingProducts.join(", ")}`);
  process.exit(1);
}

console.log("产品          dur-enter  dur-exit  reduced-motion  问题");
for (const r of rows) {
  console.log(
    `${r.id.padEnd(14)}${String(r.enter).padEnd(11)}${String(r.exit).padEnd(10)}${(r.hasRm ? "有" : "缺").padEnd(16)}${r.issues.length}`,
  );
}
console.log("");

for (const r of rows) {
  if (!r.issues.length) continue;
  console.log(`${r.id}：`);
  for (const it of r.issues.slice(0, 12)) console.log(`  ${it.rule} ${it.at}  ${it.detail}`);
  if (r.issues.length > 12) console.log(`  …另有 ${r.issues.length - 12} 处`);
  console.log("");
}

console.log(`\n合计问题 ${fails} 处`);
process.exit(fails > 0 ? 1 : 0);
