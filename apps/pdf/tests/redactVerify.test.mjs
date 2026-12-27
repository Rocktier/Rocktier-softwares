// Batch A3：PDF 真涂黑文本层泄露自检认证徽章接线断言。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, '..', p), 'utf8');

test('PDF 涂黑完成后展示可关闭的零残留核验徽章与双语文案', () => {
  const app = read('src/App.tsx');
  const css = read('src/styles/app.css');
  const en = read('src/i18n/en.ts');
  const zh = read('src/i18n/zh.ts');

  assert.match(app, /setRedactAudit\(\{/);
  assert.match(app, /residualRegions:\s*outcome\.residualRegions/);
  assert.match(app, /className=\{`redact-audit/);
  assert.match(app, /t\('redact\.verifiedClean'/);
  assert.match(app, /t\('redact\.verifiedResidual'/);
  assert.match(css, /\.redact-audit\s*\{[\s\S]*border-radius:\s*var\(--radius-10\)/);
  assert.match(css, /\.redact-audit\.is-clean\s*\{/);
  for (const k of ['verifiedClean', 'verifiedResidual', 'dismiss']) {
    assert.ok(en.includes(`${k}:`), `en 缺 redact.${k}`);
    assert.ok(zh.includes(`${k}:`), `zh 缺 redact.${k}`);
  }
});
