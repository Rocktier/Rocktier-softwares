// Journal macOS 原生侧栏材质契约（window-vibrancy Sidebar）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("macOS 平台配置只给窗口加透明并把基础窗口字段原样带过去", () => {
  const base = JSON.parse(read("src-tauri/tauri.conf.json"));
  const mac = JSON.parse(read("src-tauri/tauri.macos.conf.json"));
  assert.equal(mac.app.macOSPrivateApi, true);
  assert.equal(mac.app.windows.length, 1);
  const { transparent, ...macWindow } = mac.app.windows[0];
  assert.equal(transparent, true);
  assert.deepEqual(macWindow, base.app.windows[0]);
});

test("Rust 侧接入 window-vibrancy 的 Sidebar 材质并同步窗口深浅", () => {
  const cargo = read("src-tauri/Cargo.toml");
  assert.match(cargo, /\[target\.'cfg\(target_os = "macos"\)'\.dependencies\][^[]*window-vibrancy = "0\.6"/s);
  const main = read("src-tauri/src/main.rs");
  assert.match(main, /apply_vibrancy/);
  assert.match(main, /NSVisualEffectMaterial::Sidebar/);
  assert.match(main, /set_native_window_theme/);
  const hook = read("src/hooks/useTheme.tsx");
  assert.match(hook, /invoke\("set_native_window_theme", \{ theme \}\)/);
});

test("CSS 只在 macOS 让壳层透明、侧栏去掉 CSS 模糊改透原生材质，主区补回柔光底", () => {
  const css = read("src/styles/global.css");
  assert.match(css, /html\.is-mac body,\s*html\.is-mac \.app-root\s*\{\s*background:\s*transparent;/s);
  assert.match(css, /html\.is-mac \.sidebar\s*\{[^}]*backdrop-filter:\s*none;/s);
  assert.match(css, /html\.is-mac \.app-main\s*\{[^}]*background-color:\s*var\(--canvas\);/s);
});
