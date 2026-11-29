// 空态三件套闸门 —— 2026-11-29 立（R6）
//
// 为什么要有这一道：
//   空态是每个用户看到的第一屏，却一直在退化。最典型的是 compressor：
//   只写「拖进来，或点右上角『添加文件』」—— 主按钮在屏幕另一头，
//   用户得先找它再回来。R6 定的结构只有三行：
//     ① 主句 —— 这里是什么（动词明确）
//     ② 次要行 —— 能放什么格式、有什么限制
//     ③ 主按钮 —— 从哪开始（可附「最近文件」）
//
//   判据只看「三件是否都在」，不规定排版与文案：换成别的词、挪个位置都仍然绿，
//   只有「删掉其中一件」才会红。这正是要守的东西 —— 三件里少一件，第一屏就
//   得靠猜。
//
//   不适用于 markdown / write：它们没有空态（永远有一份未命名文档），
//   在表里显式记为 N/A，而不是假装通过。
//
// 用法: node empty-state.mjs <familyRoot> [--self-test]

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] || ".";
const selfTest = process.argv.includes("--self-test");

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

const dirOf = (id) => {
  for (const p of [LEGACY[id], join("apps", id), id]) {
    if (!p) continue;
    const d = join(root, p);
    if (existsSync(d)) return d;
  }
  return null;
};

const read = (id, rel) => {
  const d = dirOf(id);
  if (!d) return null;
  const p = join(d, rel);
  return existsSync(p) ? readFileSync(p, "utf8") : null;
};

/*
 * 每条：主句 / 次要行 / 主按钮三个「标记」，三段都必须出现。
 * 标记取的是结构里最不容易被顺手删掉的那个符号，不是文案本身。
 */
const CHECKS = [
  {
    id: "pdf",
    file: "src/components/DropZone.tsx",
    sentence: "empty.title",
    detail: "empty.subtitle",
    cta: "btn btn-primary",
  },
  {
    id: "cad-viewer",
    file: "src/components/EmptyState.svelte",
    sentence: "class=\"display\"",
    detail: "emptyLead",
    cta: "class=\"btn\"",
  },
  {
    id: "pic2webp",
    file: "src/index.html",
    sentence: "empty-hint",
    detail: "dropzone-hint",
    cta: "id=\"empty-cta\"",
  },
  {
    id: "compressor",
    file: "src/App.tsx",
    sentence: "还没有文件",
    detail: "empty-sub",
    cta: "empty-cta",
  },
  {
    id: "ocr",
    file: "ui/index.html",
    sentence: "dropBig",
    detail: "dropSub1",
    cta: "drop-cta",
  },
  {
    id: "journal",
    // 时间线空态没有独立组件入口，主句与次要行都在 i18n 里；
    // 第三件由文案承担：必须指到「今天」这个具体位置，而不是泛泛说「去写」。
    file: "src/i18n/zh.ts",
    sentence: "empty: \"暂无日记。\"",
    detail: "emptyHint",
    cta: "今天",
  },
];

const NA = {
  markdown: "永远有一份未命名文档，没有空态",
  write: "同上",
};

function missing(check, text) {
  if (text == null) return [`读不到 ${check.file}`];
  const out = [];
  if (!text.includes(check.sentence)) out.push(`主句标记缺失（${check.sentence}）`);
  if (!text.includes(check.detail)) out.push(`次要行标记缺失（${check.detail}）`);
  if (!text.includes(check.cta)) out.push(`主按钮标记缺失（${check.cta}）`);
  return out;
}

if (selfTest) {
  let broken = 0;
  for (const c of CHECKS) {
    const text = read(c.id, c.file);
    if (text == null) {
      console.error(`✗ self-test 读不到 ${c.id}/${c.file}`);
      broken += 1;
      continue;
    }
    if (missing(c, text).length) {
      console.error(`✗ self-test 原文就不通过：${c.id}`);
      broken += 1;
    }
    for (const key of ["sentence", "detail", "cta"]) {
      const mutated = text.split(c[key]).join("__removed__");
      if (missing(c, mutated).length === 0) {
        console.error(`✗ self-test 负对照没红：${c.id} 删掉 ${key} 仍判通过`);
        broken += 1;
      }
    }
  }
  if (broken) {
    console.error(`\n负对照 ${broken} 处失败 —— 判据本身不可信`);
    process.exit(1);
  }
  console.log(`负对照 ${CHECKS.length * 3} 条全部按预期报红（判据有效）`);
  process.exit(0);
}

let fails = 0;
const lines = [];
lines.push("空态三件套（主句 / 次要行 / 主按钮）");
for (const c of CHECKS) {
  const bad = missing(c, read(c.id, c.file));
  lines.push(`  ${bad.length === 0 ? "✓" : "✗"} ${c.id}`);
  for (const b of bad) lines.push(`      ${b}`);
  fails += bad.length;
}
for (const [id, why] of Object.entries(NA)) {
  lines.push(`  – ${id}  N/A（${why}）`);
}
console.log(lines.join("\n"));
console.log(`\n合计问题 ${fails} 处`);
process.exit(fails > 0 ? 1 : 0);
