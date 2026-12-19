// P0-2：PDF 具名撤销/重做 + 保存后保留撤销栈契约测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, '..');
const read = (p) => readFileSync(join(APP, p), 'utf8');

test('Rust HistoryEntry 与 DocumentInfo 暴露 undo_label / redo_label', () => {
  const state = read('src-tauri/src/state.rs');
  assert.match(state, /pub struct HistoryEntry/);
  assert.match(state, /pub undo: Vec<HistoryEntry>/);
  assert.match(state, /pub redo: Vec<HistoryEntry>/);

  const pdf = read('src-tauri/src/pdf.rs');
  assert.match(pdf, /pub undo_label: Option<String>/);
  assert.match(pdf, /pub redo_label: Option<String>/);
});

test('save_document 不清空撤销栈，且前端 adoptSaved 保留 undoLabel / redoLabel', () => {
  const commands = read('src-tauri/src/commands.rs');
  const saveStart = commands.indexOf('pub async fn save_document(');
  const saveEnd = commands.indexOf('pub async fn extract_pages(', saveStart);
  assert.ok(saveStart > 0 && saveEnd > saveStart);
  const saveBody = commands.slice(saveStart, saveEnd);
  assert.doesNotMatch(saveBody, /undo\.clear|redo\.clear/);

  const hook = read('src/hooks/usePdf.ts');
  const adoptStart = hook.indexOf('const adoptSaved =');
  const adoptEnd = hook.indexOf('const openPath =', adoptStart);
  assert.ok(adoptStart > 0 && adoptEnd > adoptStart);
  const adoptBody = hook.slice(adoptStart, adoptEnd);
  assert.match(adoptBody, /\.\.\.prev/);
  assert.doesNotMatch(adoptBody, /undoLabel|redoLabel/);
});

test('commands.rs 所有变更入口都写入动作键并经 open_doc_info 回传', () => {
  const commands = read('src-tauri/src/commands.rs');
  const expected = [
    'deletePages',
    'rotatePages',
    'movePage',
    'cropPages',
    'setMetadata',
    'stamp',
    'redact',
    'addMarkup',
    'addNote',
    'addSignature',
    'setFormValues',
    'flatten',
  ];
  for (const key of expected) {
    assert.match(commands, new RegExp(`"${key}"`), `missing history key ${key}`);
  }
  const en = read('src/i18n/en.ts');
  const zh = read('src/i18n/zh.ts');
  for (const key of expected) {
    assert.match(en, new RegExp(`\\b${key}:`), `en missing history.${key}`);
    assert.match(zh, new RegExp(`\\b${key}:`), `zh missing history.${key}`);
  }
  assert.match(en, /undoNamed:/);
  assert.match(en, /redoNamed:/);
  assert.match(zh, /undoNamed:/);
  assert.match(zh, /redoNamed:/);
});

test('Toolbar 根据 undoLabel / redoLabel 显示具名提示并控制禁用态', () => {
  const tb = read('src/components/Toolbar.tsx');
  assert.match(tb, /doc\?\.undoLabel/);
  assert.match(tb, /doc\?\.redoLabel/);
  assert.match(tb, /disabled=\{!doc \|\| busy \|\| !doc\.undoLabel\}/);
  assert.match(tb, /disabled=\{!doc \|\| busy \|\| !doc\.redoLabel\}/);
});
