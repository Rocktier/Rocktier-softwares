import { describe, expect, it } from "vitest";
// @ts-ignore vitest runs the test on Node; the app tsconfig ships no @types/node.
import { readFileSync } from "node:fs";
import baseConfRaw from "../../src-tauri/tauri.conf.json?raw";
import macConfRaw from "../../src-tauri/tauri.macos.conf.json?raw";
import cargoToml from "../../src-tauri/Cargo.toml?raw";
import libRs from "../../src-tauri/src/lib.rs?raw";
import useThemeTs from "../hooks/useTheme.ts?raw";

const appCss = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8");

const baseConf = JSON.parse(baseConfRaw);
const macConf = JSON.parse(macConfRaw);

describe("macOS native sidebar vibrancy", () => {
  it("macOS 平台配置只给窗口加透明并把基础窗口字段原样带过去", () => {
    expect(macConf.app.macOSPrivateApi).toBe(true);
    expect(macConf.app.windows).toHaveLength(1);
    const { transparent, ...macWindow } = macConf.app.windows[0];
    expect(transparent).toBe(true);
    expect(macWindow).toEqual(baseConf.app.windows[0]);
  });

  it("Rust 侧接入 window-vibrancy 的 Sidebar 材质并同步窗口深浅", () => {
    expect(cargoToml).toMatch(
      /\[target\.'cfg\(target_os = "macos"\)'\.dependencies\][^[]*window-vibrancy = "0\.6"/s
    );
    expect(libRs).toContain("apply_vibrancy");
    expect(libRs).toContain("NSVisualEffectMaterial::Sidebar");
    expect(libRs).toContain("set_native_window_theme");
    expect(useThemeTs).toMatch(/invoke\("set_native_window_theme", \{ theme: resolved \}\)/);
  });

  it("CSS 只在 macOS 让壳层透明、侧栏走半透抽屉令牌，顶栏/状态栏垫 canvas", () => {
    expect(appCss).toMatch(
      /html\.is-mac body,\s*html\.is-mac \.app-shell\s*\{\s*background:\s*transparent;/s
    );
    expect(appCss).toMatch(/html\.is-mac \.sidebar\s*\{[^}]*var\(--glass-drawer-a\)/s);
    expect(appCss).toMatch(
      /html\.is-mac \.topbar,\s*html\.is-mac \.status-bar\s*\{[^}]*background-color:\s*var\(--canvas\);/s
    );
  });
});
