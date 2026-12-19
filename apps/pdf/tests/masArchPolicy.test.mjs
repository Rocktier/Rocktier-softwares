// MAS 轨架构口径（2026-12-19 定案）：apps/pdf/scripts/build-appstore.sh 出 arm64 单架构，
// 且 pack / sign 两侧都必须逐 Mach-O 验 arm64。改回 universal 等于把「主程序双架构、
// sidecar 单架构」这种两个架构各坏一半的包重新放上货架，所以把口径钉在这里。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const sh = readFileSync(join(here, "..", "scripts", "build-appstore.sh"), "utf8").replace(/\r\n/g, "\n");
const yml = readFileSync(join(here, "..", "..", "..", ".github", "workflows", "pdf-mas-package.yml"), "utf8").replace(/\r\n/g, "\n");
const buildRs = readFileSync(join(here, "..", "src-tauri", "build.rs"), "utf8").replace(/\r\n/g, "\n");

const pack = sh.slice(sh.indexOf("cmd_pack()"), sh.indexOf("cmd_sign()"));
const sign = sh.slice(sh.indexOf("cmd_sign()"));

test("MAS pack 只编 arm64，不再走 universal", () => {
  assert.match(pack, /--target aarch64-apple-darwin/, "pack 没走 aarch64 target");
  assert.match(pack, /target\/aarch64-apple-darwin\/release\/bundle\/macos/, "取包目录还指着 universal");
  assert.doesNotMatch(pack, /--target universal-apple-darwin/, "universal 会把 pdfium 的 last-wins 覆盖坑带回来");
});

test("pack 与 sign 都逐 Mach-O 验 arm64", () => {
  for (const [name, body] of [["pack", pack], ["sign", sign]]) {
    assert.match(body, /lipo -archs/, `${name} 没有架构断言`);
    assert.match(body, /-name '\*\.dylib' -o -perm -111/, `${name} 只查了主程序，sidecar 漏了`);
    assert.match(body, /grep -q arm64/, `${name} 的断言没判 arm64`);
  }
  // universal 时代那条「必须含 x86_64」的断言必须退场，否则 arm64 包永远出不了件
  assert.doesNotMatch(sign, /\*arm64\*x86_64\*/, "sign 仍在要求双架构");
  assert.doesNotMatch(pack, /缺 x86_64 架构/, "pack 仍在要求双架构");
});

test("workflow 口径与脚本一致，闸门在位", () => {
  assert.match(yml, /name: Build MAS-channel arm64 \.app/, "job 名还写着 universal");
  assert.match(yml, /Verify every Mach-O carries arm64/, "出件处的架构闸门被摘了");
  assert.match(yml, /^    runs-on: macos-15$/m, "构建池不是 arm64 的 macos-15");
});

test("build.rs 把 universal 的 last-wins 陷阱写在了脸上", () => {
  assert.match(buildRs, /same\* `pdfium-runtime\/` dir|same `pdfium-runtime\/` dir/,
    "没记录「universal 两遍编译写同一个目录、后一遍覆盖前一遍」这条");
});
