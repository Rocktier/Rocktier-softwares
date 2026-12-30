// MAS 审核雷区（2.1(b)）接线判据：商店版没有 Help 菜单，购买入口必须常驻可见。
// Compressor 此前只在「导出被许可拦下」时弹一次对话框，试用期内审核员什么都看不见。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "..", p), "utf8").replace(/\r\n/g, "\n");

test("状态栏徽标覆盖 MAS 渠道并接到 openLicense", () => {
  const app = read("src/App.tsx");
  const i = app.indexOf('className="badge-license"');
  assert.notEqual(i, -1, "App.tsx 里没有 .badge-license 徽标");
  const around = app.slice(i - 700, i + 900);
  assert.match(around, /license\.channel === "direct" \|\| license\.channel === "mas"/,
    "徽标条件不含 mas 渠道 —— 商店版没有购买入口（2.1(b)）");
  assert.match(around, /onClick=\{openLicense\}/, "徽标没接到许可弹窗");
  assert.match(around, /t\("购买 — \$9\.99", "Buy — \$9\.99"\)/, "MAS 徽标文案必须直接写购买价格");
});

test("微软商店渠道仍然不出购买提示（引导站外购买红线）", () => {
  const app = read("src/App.tsx");
  assert.doesNotMatch(app, /license\.channel === "store"/, "store 渠道冒出许可徽标 = 商店审核雷区");
});

test("Help 菜单只在直发轨出现（2.4.5(vii)）", () => {
  const lib = read("src-tauri/src/lib.rs");
  assert.match(lib, /license::channel\(\) == "direct"/, "Help 菜单的渠道分支丢了");
});

test("MAS 授权状态读取 StoreKit 权益，而不是只读本地回执（2.1(b)）", () => {
  const lib = read("src-tauri/src/lib.rs");
  assert.match(lib, /channel\(\) == "mas" && crate::license::mas_unlocked\(\)/,
    "current_license 没查 StoreKit 缓存 —— 付款成功后仍判未购买");
});
