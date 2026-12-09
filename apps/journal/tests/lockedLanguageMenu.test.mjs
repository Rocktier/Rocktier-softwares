// 实机复测发现：保险库未解锁时 View → Switch Language 点不动。
//
// Rust 菜单在锁定页同样可用、事件照发 menu:toggle-lang，但监听挂在 AppShell，
// 而 AppShell 只在 isAuthenticated 后渲染 —— 锁屏/建库页永远收不到事件，
// 菜单也不重建。语言监听必须挂在常驻的 AppInner，且只挂一处（否则一次点击
// 连切两次语言，等于没切）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("AppInner：常驻组件订阅 menu:toggle-lang", () => {
  const src = read("src/App.tsx");
  assert.match(src, /useTranslation/, "App.tsx 必须拿到 changeLocale");
  // 菜单 id 保留字面量：家族闸门 menu-action-has-frontend-handler 按 id 字面量扫前端
  assert.match(src, /const MENU_TOGGLE_LANGUAGE = "toggle-lang"/, "缺菜单 id 字面量，闸门会报无前端分支");
  assert.match(src, /listen\(`menu:\$\{MENU_TOGGLE_LANGUAGE\}`/, "AppInner 缺 toggle-lang 监听");
  assert.match(
    src,
    /changeLocale\(locale === "en-US" \? "zh-CN" : "en-US"\)/,
    "菜单切换必须 en/zh 对切",
  );
});

test("AppShell：不再重复监听 menu:toggle-lang（避免双切）", () => {
  const src = read("src/components/AppShell.tsx");
  assert.doesNotMatch(
    src,
    /listen\(`menu:\$\{MENU_TOGGLE_LANGUAGE\}`/,
    "AppShell 仍监听 toggle-lang，会和 AppInner 各切一次",
  );
});
