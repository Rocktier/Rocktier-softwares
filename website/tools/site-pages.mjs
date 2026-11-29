/* 站点页面清单与页面名 —— 单一真源。
 *
 * 2026-11-30：`privacy/deeplog.html` 上线后，抽取器与自检脚本**各自**用
 * `readdirSync(root).filter(f => f.endsWith(".html"))` 枚举页面。两个后果：
 *
 *   · 子目录页面一个都扫不到。抽取器不进字典（zh 的 630 键里 deeplog 零条），
 *     自检也看不见它引用过的键，于是把刚补的 23 条中文报成「孤儿键」。
 *   · 页面名一边用文件名、一边用 `data-page`。运行时 js/i18n.js 读的是
 *     `data-page`，所以只要两处推导出不同字符串，译文就会静默不生效
 *     —— 页面老实显示英文，控制台一声不响。
 *
 * 现在两边都调这里：递归找 HTML，页面名一律取 `<html data-page>`，
 * 只有缺失时才退回文件名，并当场警告（缺失就是站点自己的 bug）。
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/* 不可能是页面、且体量很大的目录，进递归会白烧时间。 */
const SKIP_DIRS = new Set([
  "node_modules", ".vercel", ".git", "assets", "fonts", "css", "js", "i18n",
]);

/**
 * 递归列出站点 HTML，返回相对 root 的 POSIX 风格路径（"privacy/deeplog.html"）。
 * 排序交给调用方，这里只保证不重不漏。
 */
export function listHtml(root, rel = "") {
  const out = [];
  for (const ent of readdirSync(join(root, rel), { withFileTypes: true })) {
    const name = ent.name;
    const nextRel = rel ? `${rel}/${name}` : name;
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(name) || name.startsWith(".")) continue;
      out.push(...listHtml(root, nextRel));
    } else if (name.endsWith(".html")) {
      out.push(nextRel);
    }
  }
  return out;
}

const CACHE = new Map();

/** 页面名：`<html data-page="…">`，缺失时退回文件名并警告。 */
export function pageOf(root, file) {
  const id = `${root}::${file}`;
  if (CACHE.has(id)) return CACHE.get(id);
  let page = file.replace(/^.*\//, "").replace(/\.html$/, "");
  try {
    const src = readFileSync(join(root, file), "utf8");
    const m = /<html\b[^>]*\bdata-page="([^"]+)"/.exec(src);
    if (m) page = m[1];
    else console.error(`  ⚠️ ${file} 没有 data-page，退回文件名「${page}」`);
  } catch (e) {
    console.error(`  ⚠️ ${file} 读取失败：${e.message}`);
  }
  CACHE.set(id, page);
  return page;
}
