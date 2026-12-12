import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const globalCss = fs.readFileSync(path.join(root, 'src/styles/global.css'), 'utf8');
const appCss = fs.readFileSync(path.join(root, 'src/styles/app.css'), 'utf8');
const compressDialog = fs.readFileSync(path.join(root, 'src/components/CompressDialog.tsx'), 'utf8');

test('PDF 模态框与全局裸 button 在深色模式下不得退回浏览器默认白底白字', () => {
  assert.match(
    globalCss,
    /button\s*\{[^}]*background:\s*transparent/,
    'global.css 的 button 复位必须显式声明 background: transparent，避免 WebView2 深色模式白底白字',
  );
  assert.match(
    appCss,
    /\.modal-footer\s+button,\s*\.modal-body\s+button\s*\{[^}]*background:\s*var\(--bg-card\)[^}]*color:\s*var\(--text-primary\)/s,
    'app.css 必须为 .modal-footer button 与 .modal-body button 提供深浅主题安全兜底',
  );
  assert.match(
    compressDialog,
    /className="btn btn-primary"[^>]*onClick=\{.*run/,
    'CompressDialog 主操作按钮应显式使用 .btn.btn-primary',
  );
});
