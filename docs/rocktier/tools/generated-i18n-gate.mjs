#!/usr/bin/env node
/**
 * generated-i18n（2026-12-05，阶段 322 的判据缺口）
 *
 * 背景：`f34d560` 把官网文案直接改在 `website/i18n/en.json` / `zh.json` 上。
 * 那两个文件头部自己写着「由 tools/gen-site-i18n.mjs 生成」，源是 HTML 的
 * `data-i18n` 元素文本（英文）与 `tools/i18n/zh.mjs`（中文）。在副本上重跑
 * extract + gen，8 个键（5 英 3 中）全部回滚；而且默认英文页读静态 HTML、
 * 切回英文读 en.json，同一页面出现两套文案。
 * `check-site-i18n` 只查译文占位符，查不出「改错了地方」。
 *
 * 判据：在临时副本上重跑生成器，与仓库里提交的 JSON 做键级比对。
 * 不等即报红，并逐键列出会被回滚的改动。自带 --self-test：
 * 注入一处假改动必须报红，未改动必须绿。
 *
 * 不检查其余 6 种语言 —— 它们由 zh.mjs 同源生成，en/zh 一致即证明源没被绕过。
 */

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(join(HERE, "..", "..", "..")); // monorepo 根
const SITE = join(ROOT, "website");

function flat(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flat(v, key, out);
    // 数组（官网 prices 的价格列表）是两个 JSON 对象里的不同引用，
    // 直接按引用比会全部假红；序列化后再比。
    else out[key] = Array.isArray(v) ? JSON.stringify(v) : v;
  }
  return out;
}

function regenIn(tmp) {
  execFileSync(process.execPath, ["tools/extract-site-i18n.mjs"], { cwd: tmp, stdio: "pipe" });
  execFileSync(process.execPath, ["tools/gen-site-i18n.mjs", "--lang", "zh"], { cwd: tmp, stdio: "pipe" });
}

function compare(committedDir, generatedDir) {
  const bad = [];
  for (const lang of ["en", "zh"]) {
    const a = flat(JSON.parse(readFileSync(join(committedDir, `${lang}.json`), "utf8")));
    const b = flat(JSON.parse(readFileSync(join(generatedDir, `${lang}.json`), "utf8")));
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      if (a[k] === b[k]) continue;
      bad.push({ lang, key: k, committed: String(a[k]).slice(0, 80), generated: String(b[k]).slice(0, 80) });
    }
  }
  return bad;
}

function selfTest() {
  const tmp = mkdtempSync(join(tmpdir(), "i18n-gate-selftest-"));
  try {
    cpSync(SITE, tmp, { recursive: true, filter: (p) => !/node_modules|\.git/.test(p) });
    regenIn(tmp);
    const clean = compare(join(SITE, "i18n"), join(tmp, "i18n"));
    if (clean.length) {
      console.error(`✗ self-test 正例：仓库本身就不等于生成结果（${clean.length} 键）`);
      for (const b of clean.slice(0, 5)) console.error(`   ${b.lang} ${b.key}`);
      process.exit(1);
    }
    // 注入一处假的手改：切回英文的基线值被改掉
    const p = join(tmp, "i18n", "en.json");
    const d = JSON.parse(readFileSync(p, "utf8"));
    d.keys["nav.products"] = "__HAND_EDITED__";
    writeFileSync(p, JSON.stringify(d));
    const dirty = compare(join(SITE, "i18n"), join(tmp, "i18n"));
    // flat() 后键带顶层前缀（keys.nav.products）
    const caught = dirty.some((b) => b.lang === "en" && b.key.endsWith("nav.products"));
    if (!caught) {
      console.error("✗ self-test 反例：注入手改后闸门没报红");
      process.exit(1);
    }
    console.log("✓ generated-i18n self-test 2/2（正例绿 / 手改红）");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (argv.includes("--self-test")) selfTest();
else {
  const tmp = mkdtempSync(join(tmpdir(), "i18n-gate-"));
  try {
    cpSync(SITE, tmp, { recursive: true, filter: (p) => !/node_modules|\.git/.test(p) });
    regenIn(tmp);
    const bad = compare(join(SITE, "i18n"), join(tmp, "i18n"));
    if (bad.length) {
      console.error(`✗ generated-i18n：${bad.length} 个键改在了生成产物上，下次 extract+gen 会静默回滚`);
      for (const b of bad.slice(0, 20)) {
        console.error(`  ${b.lang} ${b.key}\n    提交值: ${b.committed}\n    生成值: ${b.generated}`);
      }
      console.error("  修法：英文写回 HTML 元素文本，中文写回 website/tools/i18n/zh.mjs，再重跑生成器");
      process.exit(1);
    }
    console.log("✓ generated-i18n：en/zh 与生成器输出键级一致");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
