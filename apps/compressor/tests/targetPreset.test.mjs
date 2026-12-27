// 阶段 346 · 子包三：2 MB 目标档必须 UI → 前端 → Rust 命令 → Go 引擎全链路在位。
//
// 这不是修复缺陷，而是给既有实现上锁：任一环掉了，压缩目标会静默失效
// （用户选了 2 MB，产物仍按质量档走）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("UI 预设含 2 MB（十进制 2,000,000）及高频场景档（300 KB / 500 KB / 10 MB）", () => {
  const src = read("src/App.tsx");
  assert.match(src, /value:\s*300_000,\s*label:\s*"300 KB"/);
  assert.match(src, /value:\s*500_000,\s*label:\s*"500 KB"/);
  assert.match(src, /value:\s*2_000_000,\s*label:\s*"2 MB"/);
  assert.match(src, /value:\s*10_000_000,\s*label:\s*"10 MB"/);
  assert.match(src, /className="target-hint"/);
});

test("前端只在图片输入上传 target_bytes", () => {
  const src = read("src/App.tsx");
  assert.match(src, /target_bytes:\s*\n?\s*IMAGE_EXTS\.has\(extOf\(f\.name\)\) && targetRef\.current > 0/);
});

test("Rust 单文件与批量命令都把 target_bytes 转成 --target-bytes", () => {
  const src = read("src-tauri/src/lib.rs");
  const hits = [...src.matchAll(/target_bytes\.filter\(\|n\| \*n > 0\)/g)];
  assert.ok(hits.length >= 2, `target_bytes 透传点 ${hits.length} 处，应为 2（单文件 + 批量）`);
  assert.match(src, /cmd\.arg\("--target-bytes"\)\.arg\(n\.to_string\(\)\)/);
  assert.match(src, /args\.push\("--target-bytes"\.to_string\(\)\)/);
});

test("Go 引擎解析 --target-bytes 并走目标压缩路径", () => {
  const src = read("compress-engine/main.go");
  assert.match(src, /case "--target-bytes":/);
  assert.match(src, /if targetBytes > 0 \{/);
  assert.match(src, /compressImageToTarget\(/);
});
test("A2-b 隐私元数据回执：Go 输出脱敏摘要 + 前端行内单行徽章", () => {
  const go = read("compress-engine/main.go");
  const meta = read("compress-engine/metadata.go");
  const app = read("src/App.tsx");
  const css = read("src/styles.css");
  assert.match(go, /MetadataStripped \[\]string `json:"metadataStripped,omitempty"`/);
  assert.match(go, /summarizeJPEGMetadata\(raw\)/);
  assert.match(meta, /func summarizeJPEGMetadata/);
  assert.match(meta, /"GPS", "Camera", "Taken Date", "Software"/);
  assert.match(app, /metadataStripped\?: string\[\]/);
  assert.match(app, /className="meta-stripped"/);
  assert.match(app, /t\("已移除：", "Stripped: "\)/);
  assert.match(css, /\.meta-stripped\s*\{[^}]*white-space:\s*nowrap/s);
});
