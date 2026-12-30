// MAS 审核雷区（2.1(b)）接线判据：Journal 的商店版此前只有「到期事件」这一条路
// 能打开许可弹窗，试用期内审核员看不到任何购买入口（Pic2WebP 1.10.10 同款被打回）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "..", p), "utf8").replace(/\r\n/g, "\n");

test("侧栏购买徽标接线到 AppShell 的 openLicense", () => {
  const shell = read("src/components/AppShell.tsx");
  assert.match(shell, /onLicenseClick=\{openLicense\}/, "Sidebar 没接上 openLicense");
  assert.match(shell, /license=\{license\}/, "Sidebar 拿不到授权状态");

  const side = read("src/components/Sidebar.tsx");
  assert.match(side, /license\?\.channel === "mas" && license\.status !== "licensed"/,
    "徽标条件不对 —— 商店版必须出现（2.1(b)）");
  assert.match(side, /onClick=\{onLicenseClick\}/, "徽标没接点击回调");
  assert.match(side, /t\("license\.buyChip"\)/, "徽标文案没走 i18n");
});

test("buyChip 键两种语言都在，且带价格", () => {
  for (const f of ["src/i18n/en.ts", "src/i18n/zh.ts"]) {
    const src = read(f);
    const hit = src.match(/buyChip: "([^"]+)"/);
    assert.ok(hit, `${f} 缺 license.buyChip`);
    assert.ok(hit[1].includes("$9.99"), `${f} 的 buyChip 未写价格：${hit[1]}`);
  }
});

test("Help 菜单只在直发轨出现（2.4.5(vii)）", () => {
  const menu = read("src-tauri/src/menu.rs");
  assert.match(menu, /license::channel\(\) == "direct"/, "Help 菜单的渠道分支丢了");
});

test("MAS 授权状态读取 StoreKit 权益，而不是只读本地回执（2.1(b)）", () => {
  const gate = read("src-tauri/src/license_gate.rs");
  assert.match(gate, /channel\(\) == "mas" && crate::license::mas_unlocked\(\)/,
    "current_license 没查 StoreKit 缓存 —— 付款成功后仍判未购买");
});
