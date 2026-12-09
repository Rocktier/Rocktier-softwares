// 实机复测发现：点「复制文本」后状态栏显示原始模板「已复制 {n} 字符…」。
//
// i18n.t(path, vars) 只按对象键插值（i18n.js `hit.split("{"+k+"}")`），
// 调用点传数字 s.chars 时不会替换。所有带 {var} 的调用都必须传对象。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("app.js：copied 文案必须传 { n } 对象，不得裸传数字", () => {
  const src = read("ui/app.js");
  assert.doesNotMatch(src, /t\('copied',\s*s\.chars\)/, "裸传 s.chars 会留下 {n} 模板");
  const ok = [...src.matchAll(/t\('copied',\s*\{\s*n:\s*s\.chars\s*\}\)/g)];
  assert.ok(ok.length >= 2, `copied 调用点 ${ok.length} 处，应为 2 处（log + status）`);
});
