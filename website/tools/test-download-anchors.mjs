import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dlHtml = fs.readFileSync(path.join(root, 'download.html'), 'utf8');
const slugs = ['cad-viewer', 'pic2webp', 'pdf', 'markdown', 'ocr', 'write', 'journal', 'compressor'];

test('download.html 必须为 8 个产品卡片提供对应 id 锚点以匹配 /download#<slug> 链接', () => {
  for (const slug of slugs) {
    assert.match(
      dlHtml,
      new RegExp(`<article\\s+class="card"\\s+id="${slug}"`),
      `download.html 缺少 id="${slug}" 锚点`,
    );
  }
});
