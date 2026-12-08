// 阶段 344 · P2-5：Journal 许可到期体验与语言切换入口。
//
// 三条判据（均为静态扫描，零依赖）：
//   ① 裸错误码 LICENSE_EXPIRED 不再被直接塞进页脚 —— 有本地化映射；
//   ② 到期时正文上方先给提示，用户不会写完点 Done 才发现存不下；
//   ③ 显示菜单里有「切换语言」，与家族其余产品一致。
//
// 这些性质都在当前实现里成立，但没有任何编译期约束 —— 有人把 catch 改回
// `setError(String(e))`、或把菜单项删掉，测试必须红。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("Editor：LICENSE_EXPIRED 经 isLicenseExpiredError 映射为本地化提示", () => {
  const src = read("src/components/Editor.tsx");
  assert.match(src, /isLicenseExpiredError/, "Editor 必须引用 isLicenseExpiredError");
  assert.match(
    src,
    /isLicenseExpiredError\(e\)\)\s*return\s*t\("editor\.licenseExpired"\)/,
    "到期错误必须翻成 editor.licenseExpired",
  );
  // 三个 catch（加载 / 保存 / 删除）都必须走 errorText，不能再就地 setError(String(e))。
  const rawSets = [...src.matchAll(/setError\(\s*(?:e instanceof Error \? e\.message : )?String\(e\)\s*\)/g)];
  assert.equal(rawSets.length, 0, "仍有裸 String(e) 直接进页脚");
  const mapped = [...src.matchAll(/setError\(errorText\(e\)\)/g)];
  assert.ok(mapped.length >= 3, `errorText 调用点只有 ${mapped.length} 处，应为 3 处`);
});

test("Editor：到期时在正文上方渲染提示条（licenseExpired prop）", () => {
  const src = read("src/components/Editor.tsx");
  assert.match(src, /licenseExpired\?:\s*boolean/, "Props 缺 licenseExpired");
  assert.match(src, /licenseExpired\s*=\s*false/, "解构缺默认值");
  assert.match(
    src,
    /\{licenseExpired && \([\s\S]{0,200}editor-license-notice[\s\S]{0,200}licenseExpiredNotice/,
    "licenseExpired 为真时必须渲染 editor-license-notice + licenseExpiredNotice",
  );
});

test("AppShell：把许可状态传进编辑器，并响应菜单「切换语言」", () => {
  const src = read("src/components/AppShell.tsx");
  assert.match(
    src,
    /licenseExpired=\{license\?\.status === "expired"\}/,
    "AppShell 必须把 expired 状态传给 Editor",
  );
  assert.match(src, /MENU_TOGGLE_LANGUAGE = "toggle-lang"/, "缺菜单项 id 常量");
  assert.match(src, /listen\(`menu:\$\{MENU_TOGGLE_LANGUAGE\}`/, "缺 toggle-lang 监听");
  assert.match(
    src,
    /changeLocale\(locale === "en-US" \? "zh-CN" : "en-US"\)/,
    "菜单切换必须调用 changeLocale 做 en/zh 对切",
  );
});

test("Rust 菜单：显示菜单含 toggle-lang，事件发 menu:toggle-language", () => {
  const src = read("src-tauri/src/menu.rs");
  assert.match(src, /switch_language:\s*&'static str/, "MenuStrings 缺 switch_language 字段");
  // 8 个语言分支各写一次（zh/ja/ko/de/es/pt/ar/_），少一个就是漏翻。
  const arms = [...src.matchAll(/switch_language:\s*"/g)];
  assert.equal(arms.length, 8, `switch_language 只有 ${arms.length} 份，应为 8`);
  assert.match(src, /"toggle-lang"/, "缺菜单项 id toggle-lang");
  assert.match(src, /emit\("menu:toggle-lang"/, "缺 menu:toggle-lang 事件");
  assert.match(
    src,
    /&\[&switch_language, &toggle_sidebar, &toggle_theme\]/,
    "显示菜单必须挂上切换语言项",
  );
});

test("字典：en/zh 都补齐两条到期文案", () => {
  for (const file of ["src/i18n/en.ts", "src/i18n/zh.ts"]) {
    const src = read(file);
    assert.match(src, /licenseExpired:\s*"/, `${file} 缺 editor.licenseExpired`);
    assert.match(src, /licenseExpiredNotice:\s*"/, `${file} 缺 editor.licenseExpiredNotice`);
  }
});
