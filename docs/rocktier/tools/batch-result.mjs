// 批量结果闸门 —— 2026-11-29 立（R3）
//
// 为什么要有这一道：
//   四款产品都能「50 个文件一起跑」，但跑完只给一个数字：
//   Pic2WebP 说「失败 37」，Compressor 说「3 个失败」，OCR 只说「失败」，
//   PDF 合并/拆分关掉对话框就当没事发生。用户拿不到「哪几个」「为什么」，
//   只能重跑或去翻输出目录 —— 建议书 §3.1 的判断是对的：这条比再加一个
//   动画重要。
//
//   这道闸门守的是「结果可追溯」的四个落点，而不是某段具体实现：
//     ① Pic2WebP：界面上有可展开的失败清单（不是只有导出按钮）；
//     ② Compressor：有失败原因展开块；
//     ③ OCR：失败分得清类别（文件坏 / 引擎没就绪 / 许可过期 / 其他），
//        且分类接进了状态栏那条路径；
//     ④ PDF：合并、拆分各自有带数量的结果回执；
//     ⑤ 三款批量/单件都有「本轮耗时」与「去哪找产物」的入口（2026-12-04，
//        计划 §三.4 的后半段：进度与失败原因属于「过程可追溯」，
//        总览与产物入口属于「结果可带走」—— 状态栏那条消息下一次操作就被冲掉，
//        而「省了多少、花了多久、文件在哪」是用户回头还想看的三件事）。
//
//   判据全部是「符号必须存在」级别，刻意不猜实现方式 —— 换一种写法只要
//   这四个能力还在就仍然是绿的。负对照由 --self-test 提供：把每条的必需
//   符号各删一次，脚本必须报红，否则判据本身是假的。
//
// 用法：
//   node batch-result.mjs <familyRoot>
//   node batch-result.mjs <familyRoot> --self-test
// 退出码 0 = 全过；1 = 有条目不达标（或负对照没红）

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] || ".";
const selfTest = process.argv.includes("--self-test");

/*
 * 农场里的目录名是历史名（"Rocktier PDF" 之类），仓里是 apps/<id>。
 * 与 family-gate.mjs 的 LEGACY_DIRS 必须保持一致 —— 少一个就整条判据读不到文件。
 */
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

const productDir = (id) => {
  for (const p of [LEGACY[id], join("apps", id), id]) {
    if (!p) continue;
    const d = join(root, p);
    if (existsSync(d)) return d;
  }
  return null;
};

const read = (dir, rel) => {
  const p = join(dir, rel);
  return existsSync(p) ? readFileSync(p, "utf8") : null;
};

/*
 * 每条判据：
 *   id     报错时给人看的名字
 *   dir    产品目录 id
 *   file   相对产品目录的路径
 *   must   必须出现的字符串（字面量，不做正则 —— 字面量更好维护，也更难被绕过）
 *   min    必须出现至少 n 次的字符串
 */
const CHECKS = [
  {
    id: "pic2webp/失败清单可展开",
    dir: "pic2webp",
    file: "src/index.html",
    must: ['id="fail-toggle"', 'id="fail-list"', 'aria-controls="fail-list"'],
  },
  {
    id: "pic2webp/清单覆盖目录展开文件",
    dir: "pic2webp",
    // 只扫 files[] 会漏掉拖文件夹进来的那一整类失败，这是本条存在的理由。
    file: "src/app.js",
    must: ["function failedEntries(", "of batchEventStatus", "batchEventMessage.get("],
  },
  {
    id: "pic2webp/清单文案双语",
    dir: "pic2webp",
    file: "src/i18n.js",
    min: [{ s: '"fail-toggle"', n: 2 }, { s: '"fail-reason-unknown"', n: 2 }],
  },
  {
    id: "compressor/失败原因展开",
    dir: "compressor",
    file: "src/App.tsx",
    must: ['className="fail-details"', "{f.error ||"],
  },
  {
    id: "compressor/展开块有样式",
    dir: "compressor",
    file: "src/styles.css",
    must: [".fail-details summary", ".fail-reason"],
  },
  {
    id: "ocr/失败分类",
    dir: "ocr",
    file: "ui/app.js",
    must: ["function classifyError(", "ui.error = wasCancelled ? \"\" : classifyError(msg)"],
  },
  {
    id: "ocr/分类文案双语",
    dir: "ocr",
    file: "ui/i18n.js",
    min: [
      { s: "errDamaged", n: 2 },
      { s: "errEngine", n: 2 },
      { s: "errLicense", n: 2 },
      { s: "errOther", n: 2 },
    ],
  },
  {
    id: "compressor/本轮总览",
    dir: "compressor",
    file: "src/App.tsx",
    // 体积对比（原始 → 输出）、耗时、产物入口三件；少一件这张卡就只剩一个数。
    must: ['className="run-summary"', "fmtDuration(", 'invoke("open_dir"'],
  },
  {
    id: "compressor/总览样式",
    dir: "compressor",
    file: "src/styles.css",
    must: [".run-summary", ".rs-flow", ".rs-open"],
  },
  {
    id: "pic2webp/本轮耗时与产物入口",
    dir: "pic2webp",
    file: "src/index.html",
    must: ['id="kv-elapsed"', 'id="stat-elapsed"', 'id="open-out-dir"'],
  },
  {
    id: "pic2webp/耗时与入口接线",
    dir: "pic2webp",
    file: "src/app.js",
    must: ["function fmtDuration(", 'invoke("open_dir"', "function updateRunResult("],
  },
  {
    id: "ocr/耗时与显示入口",
    dir: "ocr",
    file: "ui/index.html",
    must: ['id="stat-elapsed"', 'id="reveal-out"'],
  },
  {
    id: "ocr/耗时与入口接线",
    dir: "ocr",
    file: "ui/app.js",
    must: ["function fmtDuration(", 'invoke("reveal_path"', "lastRunMs"],
  },
  {
    id: "pdf/合并结果有回执",
    dir: "pdf",
    file: "src/App.tsx",
    must: ["t('toast.merged'", "t('toast.splitDone'"],
  },
  {
    id: "pdf/回执文案双语",
    dir: "pdf",
    file: "src/i18n/en.ts",
    must: ["merged:", "splitDone:"],
  },
  {
    id: "pdf/回执文案中文",
    dir: "pdf",
    file: "src/i18n/zh.ts",
    must: ["merged:", "splitDone:"],
  },
];

const countOf = (s, needle) => s.split(needle).length - 1;

/** 对一段文本跑某条判据，返回缺失项列表（空数组 = 通过）。 */
function violations(check, text) {
  if (text == null) return [`读不到 ${check.file}`];
  const bad = [];
  for (const s of check.must || []) {
    if (!text.includes(s)) bad.push(`缺 ${s}`);
  }
  for (const { s, n } of check.min || []) {
    const got = countOf(text, s);
    if (got < n) bad.push(`${s} 只出现 ${got} 次（需 ≥${n}，通常 = en + zh 两处）`);
  }
  return bad;
}

/* ---------- 负对照 ---------- */
/* 把每条的必需符号各删一次，判据必须变红。若不红，说明这条判据是空的。 */
if (selfTest) {
  let broken = 0;
  for (const c of CHECKS) {
    const dir = productDir(c.dir);
    if (!dir) {
      console.error(`✗ self-test 找不到产品目录 ${c.dir}`);
      broken += 1;
      continue;
    }
    const text = read(dir, c.file);
    if (text == null) {
      console.error(`✗ self-test 读不到 ${c.file}`);
      broken += 1;
      continue;
    }
    // 正向：原文必须通过
    if (violations(c, text).length) {
      console.error(`✗ self-test 原文就不通过：${c.id}`);
      broken += 1;
    }
    for (const s of c.must || []) {
      const mutated = text.split(s).join("__removed__");
      if (violations(c, mutated).length === 0) {
        console.error(`✗ self-test 负对照没红：${c.id} 删掉 ${s} 仍判通过`);
        broken += 1;
      }
    }
    for (const { s, n } of c.min || []) {
      // 减到 n-1 次：仍用占位符填空，保持文本结构不变
      let mutated = text;
      let guard = 0;
      while (countOf(mutated, s) >= n && guard < 100) {
        mutated = mutated.replace(s, "__removed__");
        guard += 1;
      }
      if (violations(c, mutated).length === 0) {
        console.error(`✗ self-test 负对照没红：${c.id} 把 ${s} 减到不足 ${n} 次仍判通过`);
        broken += 1;
      }
    }
  }
  if (broken) {
    console.error(`\n负对照 ${broken} 处失败 —— 判据本身不可信`);
    process.exit(1);
  }
  console.log(`负对照 ${CHECKS.length} 条全部按预期报红（判据有效）`);
  process.exit(0);
}

/* ---------- 正式检查 ---------- */
let fails = 0;
const rows = [];
for (const c of CHECKS) {
  const dir = productDir(c.dir);
  if (!dir) {
    console.log(`✗ ${c.id}：找不到产品目录 ${c.dir}`);
    fails += 1;
    continue;
  }
  const bad = violations(c, read(dir, c.file));
  rows.push({ id: c.id, ok: bad.length === 0, bad });
  fails += bad.length;
}

console.log("批量结果可追溯性");
for (const r of rows) {
  console.log(`  ${r.ok ? "✓" : "✗"} ${r.id}`);
  for (const b of r.bad) console.log(`      ${b}`);
}
console.log(`\n合计问题 ${fails} 处`);
process.exit(fails > 0 ? 1 : 0);
