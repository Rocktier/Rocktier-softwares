// MAS 审核雷区（2.1(a) / 2.1(b)）接线判据。
//
// Pic2WebP 1.10.10 被打回过一次：商店版 Help 菜单整体不出现，购买入口只剩
// 一次到期后的弹窗，审核员「找不到内购」。CAD 此前同款 —— 徽标条件只认
// direct 渠道。这里钉三条：MAS 徽标在、文案是显式购买、Help 菜单仍只对
// direct 开放（否则 2.4.5(vii) 又把「检查更新」请回来）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
// Windows runner 的 core.autocrlf 会检成 CRLF，写死 \n 的正则会在那边红。
const read = (p) => readFileSync(join(here, "..", p), "utf8").replace(/\r\n/g, "\n");

test("状态栏徽标在 MAS 渠道出现，且文案是显式购买", () => {
  const app = read("src/App.svelte");
  assert.match(
    app,
    /app\.license\.channel === "direct" \|\| app\.license\.channel === "mas"/,
    "徽标条件不含 mas 渠道 —— 商店版没有任何购买入口（2.1(b)）",
  );
  assert.match(app, /"Buy — \$14\.99"/, "MAS 徽标文案必须直接写购买价格");
  assert.match(app, /onclick=\{openLicense\}/, "徽标没接到许可弹窗");
});

test("Help 菜单仍只在直发轨出现（2.4.5(vii) 不得回流）", () => {
  const menu = read("src-tauri/src/menu.rs");
  assert.match(menu, /license::channel\(\) == "direct"/, "Help 菜单的渠道分支丢了");
  assert.match(menu, /check-updates/, "check-updates 项仍定义在 direct 分支内");
});

test("MAS 授权状态读取 StoreKit 权益，而不是只读本地回执（2.1(b)）", () => {
  const cmd = read("src-tauri/src/commands.rs");
  assert.match(cmd, /channel\(\) == "mas" && crate::license::mas_unlocked\(\)/,
    "current_license 没查 StoreKit 缓存 —— 付款成功后仍判未购买");
});
