// 图标一致性闸门（2026-12-06，阶段 329 P0-1.2）
//
// 为什么要有这一道：
//   阶段 328 把 8 款 src-tauri/icons/ 换成了 2026-12-05 新 Logo，却漏掉了
//   public/favicon.*（ocr 在 ui/）。结果桌面 / Dock 是新图标，应用内顶栏
//   （Logo.tsx / JnLogo.tsx / BrandMark.svelte 以及 markdown、write 的
//   Toolbar.tsx）仍然读旧的 favicon.png —「内外图标分裂」。
//
//   真机看一眼就能发现，但闸门要在合并前发现。判据刻意只做「字节一致」：
//   不管谁改了图标，只要窗内 favicon 与桌面图标不是同一份字节，就报红。
//
// 源图选择：
//   favicon.png 历史上是 256×256，所以优先取 256x256.png；少数产品
//   （markdown / write / compressor / cad-viewer / journal）没有这个文件，
//   取 128x128@2x.png ——它同样是 256×256 的新 Logo。ico 一律取 icon.ico。
//
// 用法: node icon-sync.mjs <repoRoot> [--self-test]
// 退出码: 0 全绿 / 1 有不一致

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const selfTest = args.includes("--self-test");
const root = args.find((a) => !a.startsWith("--")) || ".";

const APPS = [
  { id: "pdf", pub: "public" },
  { id: "markdown", pub: "public" },
  { id: "write", pub: "public" },
  { id: "compressor", pub: "public" },
  { id: "ocr", pub: "ui" },
  { id: "pic2webp", pub: "public" },
  { id: "cad-viewer", pub: "public" },
  { id: "journal", pub: "public" },
  { id: "table", pub: "public" },
];

const PNG_SOURCES = ["256x256.png", "128x128@2x.png"];

const hash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

function check(base) {
  const failures = [];
  for (const { id, pub } of APPS) {
    const appDir = join(base, "apps", id);
    const iconDir = join(appDir, "src-tauri", "icons");
    const pubDir = join(appDir, pub);

    const srcPng = PNG_SOURCES.map((n) => join(iconDir, n)).find(existsSync);
    const dstPng = join(pubDir, "favicon.png");
    const srcIco = join(iconDir, "icon.ico");
    const dstIco = join(pubDir, "favicon.ico");

    if (!srcPng) {
      failures.push(`${id}: 缺少图标源（256x256.png / 128x128@2x.png 都不存在）`);
      continue;
    }
    for (const [kind, src, dst] of [
      ["png", srcPng, dstPng],
      ["ico", srcIco, dstIco],
    ]) {
      if (!existsSync(dst)) {
        failures.push(`${id}/${kind}: ${dst} 不存在`);
      } else if (hash(src) !== hash(dst)) {
        failures.push(`${id}/${kind}: ${dst} 与 ${src} 字节不一致`);
      }
    }
  }
  return failures;
}

function runSelfTest() {
  const tmp = mkdtempSync(join(tmpdir(), "rt-icon-sync-"));
  try {
    const app = (id, pub) => {
      const d = join(tmp, "apps", id);
      const ico = join(d, "src-tauri", "icons");
      const p = join(d, pub);
      mkdirSync(ico, { recursive: true });
      mkdirSync(p, { recursive: true });
      return { ico, p };
    };
    // 全部造一致：必须绿
    for (const { id, pub } of APPS) {
      const { ico, p } = app(id, pub);
      writeFileSync(join(ico, "256x256.png"), Buffer.from(`png-${id}`));
      writeFileSync(join(ico, "icon.ico"), Buffer.from(`ico-${id}`));
      writeFileSync(join(p, "favicon.png"), Buffer.from(`png-${id}`));
      writeFileSync(join(p, "favicon.ico"), Buffer.from(`ico-${id}`));
    }
    if (check(tmp).length) throw new Error("self-test: 一致样本被误判为红");
    // 只坏一处：必须红，且只报这一款
    writeFileSync(join(tmp, "apps", "pdf", "public", "favicon.png"), Buffer.from("stale"));
    const bad = check(tmp);
    if (bad.length !== 1 || !bad[0].startsWith("pdf/png")) {
      throw new Error(`self-test: 变异样本未被准确捕获：${JSON.stringify(bad)}`);
    }
    console.log("self-test: 正反对照通过（一致绿 / 单处变异红）");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (selfTest) {
  runSelfTest();
} else {
  const failures = check(root);
  for (const { id, pub } of APPS) {
    const bad = failures.filter((f) => f.startsWith(`${id}/`) || f.startsWith(`${id}:`));
    console.log(`${bad.length ? "✗" : "✓"} ${id} · ${pub}/favicon.{png,ico} ↔ src-tauri/icons/`);
  }
  if (failures.length) {
    console.error(`\n图标一致性：${failures.length} 项不一致`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(`\n图标一致性：${APPS.length}/${APPS.length} 全绿`);
}
