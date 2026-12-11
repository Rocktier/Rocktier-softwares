// 阶段 346 · 漏斗 A：未授权时压缩到缓存预览，保存时才过授权闸门。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("compress_file 不再在压缩前硬拦，只按授权状态决定预览", () => {
  const rs = read("src-tauri/src/lib.rs");
  const body = rs.slice(rs.indexOf("async fn compress_file"), rs.indexOf("fn save_preview"));
  assert.doesNotMatch(body, /ensure_write_allowed\(\)\?/, "压缩入口不应再整体拦截");
  assert.match(body, /let preview = !current_license\(\)\.allows_write/);
  assert.match(body, /result\["preview"\]/);
});

test("预览写缓存，保存命令才过闸门", () => {
  const rs = read("src-tauri/src/lib.rs");
  const save = rs.slice(rs.indexOf("fn save_preview"), rs.indexOf("fn get_profiles"));
  assert.match(save, /ensure_write_allowed\(\)\?/);
  assert.match(save, /_compressed/);
  assert.match(rs, /save_preview,/);
});

test("引擎支持 --output 覆盖产物路径", () => {
  const go = read("compress-engine/main.go");
  assert.match(go, /case "--output":/);
  assert.match(go, /outOverride != ""/);
});

test("前端显示预览态并提供保存按钮", () => {
  const tsx = read("src/App.tsx");
  assert.match(tsx, /preview\?: boolean/);
  assert.match(tsx, /save_preview/);
  assert.match(tsx, /预览（未保存）/);
});
