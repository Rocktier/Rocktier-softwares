// 阶段 344 · CI 复检：首帧主题必须与 useTheme.ts 的默认一致。
//
// 2026-12-09 UX 审计红：index.html 的首帧脚本在「没存过偏好」时按系统给
// light，而 useTheme.ts 的 readMode() 早已改为深色基线（2026-11-15 取消
// 跟随系统）。headless 默认 prefers-color-scheme=light → 首帧浅色、挂载后
// 跳深色；审计恰在切换的 120ms 文字色过渡里采样，读到「深底 + 浅色主题的
// 深字」= 1.09:1。这既是审计抖动源，也是真实用户可见的一帧闪白。
//
// 判据：两处默认值必须同为 dark；旧 "auto" 存量仍按系统一次性落定。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const HTML = readFileSync(join(here, "..", "index.html"), "utf8");
const THEME = readFileSync(join(here, "..", "src", "hooks", "useTheme.ts"), "utf8");

test("首帧脚本无偏好时默认 dark，不再按系统给 auto/light", () => {
  assert.match(
    HTML,
    /known\.indexOf\(saved\)\s*>=\s*0\s*\?\s*saved\s*:\s*"dark"/,
    "index.html 首帧默认值与 useTheme.ts 不一致（会闪一帧浅色，且让 UX 审计采到过渡态）",
  );
  assert.doesNotMatch(HTML, /\?\s*saved\s*:\s*"auto"/, "无偏好时不应再落到 auto");
});

test("旧 auto 存量仍按系统一次性解析（不丢老用户偏好）", () => {
  assert.match(HTML, /mode\s*===\s*"auto"/, "缺 auto 分支");
  assert.match(HTML, /prefers-color-scheme:\s*light/, "auto 分支应读系统配色");
});

test("useTheme.ts 的默认值为 dark（两处判据同源）", () => {
  assert.match(
    THEME,
    /从没手动选过[：:][\s\S]{0,40}return "dark"/,
    "readMode() 默认值应保持深色基线；若改回跟随系统，需同步 index.html",
  );
});
