// P0-3：PDF 文件闭环（未保存圆点 / 在文件管理器显示当前文档 / 重开上一个文档）契约测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, '..');
const read = (p) => readFileSync(join(APP, p), 'utf8');

test('Toolbar 渲染未保存圆点、Reveal 按钮与菜单入口', () => {
  const tb = read('src/components/Toolbar.tsx');
  assert.match(tb, /className="topbar-dirty"/);
  assert.match(tb, /className="topbar-reveal"/);
  assert.match(tb, /pick\(onReveal\)/);
  assert.match(tb, /pick\(onReopenLast\)/);
  assert.match(tb, /disabled=\{!canReopenLast \|\| busy\}/);
});

test('App 维护 lastClosedPath 并接入 Cmd/Ctrl+Shift+T 与 revealInFinder', () => {
  const app = read('src/App.tsx');
  assert.match(app, /const \[lastClosedPath, setLastClosedPath\]/);
  assert.match(app, /const reopenLast = useCallback/);
  assert.match(app, /e\.shiftKey && e\.key\.toLowerCase\(\) === 't'/);
  assert.match(app, /onReveal=\{\(\) => \{/);
  assert.match(app, /revealInFinder\(pdf\.doc\.path\)/);
});

test('中英词条齐全且 CSS 遵守 radius-band 令牌', () => {
  const en = read('src/i18n/en.ts');
  const zh = read('src/i18n/zh.ts');
  assert.match(en, /reveal: 'Reveal in Finder \/ Explorer'/);
  assert.match(en, /reopenLast:/);
  assert.match(zh, /reveal: '在文件管理器中显示'/);
  assert.match(zh, /reopenLast:/);

  const css = read('src/styles/app.css');
  const start = css.indexOf('.topbar-dirty {');
  const end = css.indexOf('.topbar-spacer {', start);
  const block = css.slice(start, end);
  assert.match(block, /border-radius: var\(--radius-pill\)/);
  assert.match(block, /border-radius: var\(--radius-6\)/);
  assert.doesNotMatch(block, /border-radius:\s*\d+px/);
});
