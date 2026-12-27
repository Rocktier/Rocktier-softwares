// C5：PDF 双页并排阅读模式 + 60 秒本地自动草稿恢复契约测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  pageRowIndex,
  rowCount,
  rowPagePositions,
  spreadPages,
  spreadStart,
  spreadStepTarget,
} from '../src/services/spreadLayout.ts';
import {
  DRAFT_INTERVAL_MS,
  DRAFT_STORAGE_PREFIX,
  DRAFT_VERSION,
  buildDraft,
  clearDraft,
  draftCounts,
  draftMatchesDocument,
  draftStorageKey,
  hasDraftContent,
  isDraftNewerThan,
  parseDraft,
  readDraft,
  replayDraftAnnotations,
  shouldOfferRecovery,
  writeDraft,
} from '../src/services/draftRecovery.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, '..', p), 'utf8');

/* ── 双页并排：纯几何 ─────────────────────────────────────────── */

test('双页分组：奇偶页数与末页单页都正确', () => {
  assert.equal(rowCount(0, 'spread'), 0);
  assert.equal(rowCount(1, 'single'), 1);
  assert.equal(rowCount(5, 'single'), 5);
  assert.equal(rowCount(5, 'spread'), 3);
  assert.equal(rowCount(4, 'spread'), 2);

  assert.deepEqual(spreadPages(0, 5), [0, 1]);
  assert.deepEqual(spreadPages(1, 5), [0, 1]);
  assert.deepEqual(spreadPages(2, 5), [2, 3]);
  assert.deepEqual(spreadPages(3, 5), [2, 3]);
  assert.deepEqual(spreadPages(4, 5), [4]);
  assert.deepEqual(spreadPages(99, 4), [2, 3]);
  assert.deepEqual(spreadPages(0, 1), [0]);
  assert.deepEqual(spreadPages(0, 0), []);
  assert.equal(spreadStart(3, 5), 2);
});

test('双页模式行映射与末行越界保护', () => {
  assert.equal(pageRowIndex(0, 5, 'spread'), 0);
  assert.equal(pageRowIndex(3, 5, 'spread'), 1);
  assert.equal(pageRowIndex(4, 5, 'spread'), 2);
  assert.equal(pageRowIndex(3, 5, 'single'), 3);
  assert.deepEqual(rowPagePositions(0, 5, 'spread'), [0, 1]);
  assert.deepEqual(rowPagePositions(2, 5, 'spread'), [4]);
  assert.deepEqual(rowPagePositions(2, 5, 'single'), [2]);
  assert.deepEqual(rowPagePositions(-1, 5, 'spread'), []);
  assert.deepEqual(rowPagePositions(3, 5, 'spread'), []);
});

test('双页导航按整组翻页并在边界夹取', () => {
  // 5 页：[0,1] → [2,3] → [4]
  assert.equal(spreadStepTarget(0, 1, 5), 2);
  assert.equal(spreadStepTarget(1, 1, 5), 2);
  assert.equal(spreadStepTarget(2, 1, 5), 4);
  assert.equal(spreadStepTarget(4, 1, 5), 4);
  assert.equal(spreadStepTarget(4, -1, 5), 2);
  assert.equal(spreadStepTarget(3, -1, 5), 0);
  assert.equal(spreadStepTarget(0, -1, 5), 0);
  // 4 页：末组起点是 2，不能用奇数 3 当落点。
  assert.equal(spreadStepTarget(3, 1, 4), 2);
  assert.equal(spreadStepTarget(2, 1, 4), 2);
  assert.equal(spreadStepTarget(1, 1, 4), 2);
  assert.equal(spreadStepTarget(0, 0, 5), 0);
  assert.equal(spreadStepTarget(3, 0, 5), 2);
  assert.equal(spreadStepTarget(0, 1, 0), 0);
});

/* ── 本地草稿恢复：纯存储与校验 ──────────────────────────────── */

class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.map.delete(key);
  }
}

const doc = { path: '/docs/contract.pdf', pageCount: 5, fileSize: 123456, dirty: true };

function sampleDraft(overrides = {}) {
  const { dirty, ...rest } = overrides;
  return buildDraft({
    doc: { ...doc, dirty: dirty ?? doc.dirty },
    savedAt: 1_800_000_000_000,
    currentPage: 2,
    zoom: 1.25,
    spread: true,
    annotations: [
      {
        kind: 'markup',
        markupKind: 'highlight',
        rect: { page: 1, x: 10, y: 20, width: 80, height: 12 },
        color: [255, 235, 59],
        opacity: 0.35,
      },
      {
        kind: 'note',
        page: 0,
        x: 50,
        y: 60,
        text: 'check clause 4',
        color: [255, 200, 0],
      },
      {
        kind: 'signature',
        page: 4,
        x: 100,
        y: 40,
        width: 160,
        imagePath: '/tmp/sig.png',
      },
      {
        kind: 'redact',
        regions: [{ pageIndex: 3, x: 1, y: 2, width: 30, height: 8 }],
      },
    ],
    pendingRedactRects: [{ page: 2, x: 5, y: 6, width: 20, height: 10 }],
    ...rest,
  });
}

test('草稿键使用家族命名空间且按路径区分，60 秒周期常量正确', () => {
  assert.equal(DRAFT_INTERVAL_MS, 60_000);
  assert.equal(DRAFT_VERSION, 1);
  const a = draftStorageKey('/docs/a.pdf');
  const b = draftStorageKey('/docs/b.pdf');
  assert.ok(a.startsWith(DRAFT_STORAGE_PREFIX));
  assert.ok(b.startsWith(DRAFT_STORAGE_PREFIX));
  assert.notEqual(a, b);
  assert.equal(draftStorageKey('/docs/a.pdf'), a);
});

test('草稿写入 / 读取 / 清除往返，损坏数据安全降级', () => {
  const storage = new MemoryStorage();
  const draft = sampleDraft();
  assert.equal(writeDraft(draft, storage), true);

  const loaded = readDraft(doc.path, storage);
  assert.deepEqual(loaded, draft);
  assert.deepEqual(draftCounts(draft), { annotations: 4, redactions: 1 });
  assert.equal(hasDraftContent(draft), true);

  // 其他路径读不到这份草稿
  assert.equal(readDraft('/docs/other.pdf', storage), null);

  // 手工改坏 / 版本不符 / 非 JSON：一律当作没有草稿
  storage.setItem(draftStorageKey(doc.path), '{not json');
  assert.equal(readDraft(doc.path, storage), null);
  storage.setItem(draftStorageKey(doc.path), JSON.stringify({ ...draft, version: 99 }));
  assert.equal(readDraft(doc.path, storage), null);
  storage.setItem(draftStorageKey(doc.path), JSON.stringify({ ...draft, path: '/other.pdf' }));
  assert.equal(readDraft(doc.path, storage), null);

  writeDraft(draft, storage);
  clearDraft(doc.path, storage);
  assert.equal(readDraft(doc.path, storage), null);
});

test('parseDraft 拒绝畸形结构，不把坏草稿塞进恢复流程', () => {
  const draft = sampleDraft();
  assert.equal(parseDraft({ ...draft, annotations: [{ kind: 'markup' }] }), null);
  assert.equal(parseDraft({ ...draft, pendingRedactRects: [{ page: -1 }] }), null);
  assert.equal(parseDraft({ ...draft, savedAt: 0 }), null);
  assert.equal(parseDraft({ ...draft, path: '' }), null);
  assert.equal(parseDraft({ ...draft, pageCount: 0 }), null);
  assert.equal(parseDraft(null), null);
  // 缺省阅读状态回落到安全默认值
  const loose = parseDraft({ ...draft, currentPage: -3, zoom: 0, spread: 'yes' });
  assert.equal(loose.currentPage, 0);
  assert.equal(loose.zoom, 1);
  assert.equal(loose.spread, false);
});

test('草稿只匹配同一份文档（路径 / 页数 / 体积指纹）', () => {
  const draft = sampleDraft({ annotations: [], pendingRedactRects: [] });
  assert.equal(draftMatchesDocument(draft, doc), true);
  assert.equal(draftMatchesDocument(draft, { ...doc, path: '/other.pdf' }), false);
  assert.equal(draftMatchesDocument(draft, { ...doc, pageCount: 6 }), false);
  assert.equal(draftMatchesDocument(draft, { ...doc, fileSize: 999 }), false);
  // 体积未知（0）时只按路径 + 页数匹配
  assert.equal(draftMatchesDocument(sampleDraft({ fileSize: 0 }), doc), true);

  assert.equal(shouldOfferRecovery(null, doc), false);
  assert.equal(shouldOfferRecovery(sampleDraft({ dirty: false, annotations: [], pendingRedactRects: [] }), doc), false);
  assert.equal(shouldOfferRecovery(sampleDraft({ dirty: true, annotations: [], pendingRedactRects: [] }), doc), true);
  assert.equal(shouldOfferRecovery(sampleDraft(), doc), true);
  assert.equal(shouldOfferRecovery(sampleDraft(), { ...doc, pageCount: 6 }), false);

  assert.equal(isDraftNewerThan(sampleDraft(), 1_799_999_999_999), true);
  assert.equal(isDraftNewerThan(sampleDraft(), 1_800_000_000_000), false);
});

test('恢复时按原顺序重放标注操作', async () => {
  const calls = [];
  const result = await replayDraftAnnotations(sampleDraft().annotations, {
    markup: async (kind, rect, color, opacity) => calls.push(['markup', kind, rect, color, opacity]),
    note: async (page, x, y, text, color) => calls.push(['note', page, x, y, text, color]),
    signature: async (page, x, y, width, imagePath) =>
      calls.push(['signature', page, x, y, width, imagePath]),
    redact: async (regions) => calls.push(['redact', regions]),
  });
  assert.deepEqual(result, { applied: 4 });
  assert.deepEqual(calls.map((c) => c[0]), ['markup', 'note', 'signature', 'redact']);
  assert.deepEqual(calls[1], ['note', 0, 50, 60, 'check clause 4', [255, 200, 0]]);
  assert.equal(calls[2][5], '/tmp/sig.png');

  await assert.rejects(
    replayDraftAnnotations(sampleDraft().annotations, {
      markup: async () => {
        throw new Error('boom');
      },
      note: async () => {},
      signature: async () => {},
      redact: async () => {},
    }),
    /boom/,
  );
});

/* ── 静态接线：Toolbar / PageViewer / App / i18n / CSS ───────── */

test('工具条提供双页并排切换，默认保持单页', () => {
  const tb = read('src/components/Toolbar.tsx');
  const logo = read('src/components/Logo.tsx');
  const app = read('src/App.tsx');
  assert.match(logo, /export const IconSpread/);
  assert.match(tb, /IconSpread/);
  assert.match(tb, /spread: boolean;/);
  assert.match(tb, /onToggleSpread: \(\) => void/);
  assert.match(tb, /aria-pressed=\{spread\}/);
  assert.match(tb, /t\('viewer\.spread'\)/);
  assert.match(tb, /t\('viewer\.single'\)/);
  assert.match(app, /const \[spread, setSpread\] = useState\(false\)/);
  assert.match(app, /spread=\{spread\}/);
  assert.match(app, /onToggleSpread=\{toggleSpread\}/);
  assert.match(app, /spreadStepTarget\(current, delta, total\)/);
});

test('PageViewer 按双页行渲染并兼容窗口化、跳页与标注层', () => {
  const viewer = read('src/components/PageViewer.tsx');
  assert.match(viewer, /from '\.\.\/services\/spreadLayout'/);
  assert.match(viewer, /spread: boolean;/);
  assert.match(viewer, /rowCount\(pages\.length, mode\)/);
  assert.match(viewer, /rowPagePositions\(row, pages\.length, mode\)/);
  assert.match(viewer, /pageRowIndex\(jump\.index, pages\.length/);
  assert.match(viewer, /className="spread-row"/);
  assert.match(viewer, /const effectiveZoom = zoom \* spreadFactor/);
  // 标注层、命中与涂黑框仍由同一个 Page 组件渲染
  assert.match(viewer, /<Page[\s\S]*?zoom=\{effectiveZoom\}[\s\S]*?onMarkup=\{onMarkup\}/);
  assert.match(viewer, /className="annot-layer"/);
});

test('App 每 60 秒写本地草稿，打开时只提示恢复/丢弃，保存后清理', () => {
  const app = read('src/App.tsx');
  const banner = read('src/components/DraftRecoveryBanner.tsx');
  assert.match(app, /DRAFT_INTERVAL_MS/);
  assert.match(app, /window\.setInterval\(flush, DRAFT_INTERVAL_MS\)/);
  assert.match(app, /buildDraft\(/);
  assert.match(app, /writeDraft\(draft\)/);
  assert.match(app, /readDraft\(info\.path\)/);
  assert.match(app, /shouldOfferRecovery\(draft, info\)/);
  assert.match(app, /clearDraft\(path\)/);
  assert.match(app, /clearDraft\(recovery\.path\)/);
  assert.match(app, /<DraftRecoveryBanner/);
  assert.match(app, /onRestore=\{\(\) => void restoreDraft\(\)\}/);
  assert.match(app, /onDiscard=\{discardDraft\}/);
  assert.match(app, /replayDraftAnnotations\(draft\.annotations/);
  // 四类标注操作都进入草稿日志
  assert.match(app, /\{ kind: 'markup', markupKind, rect, color, opacity \}/);
  assert.match(app, /\{ kind: 'note', page: target\.page/);
  assert.match(app, /\{ kind: 'signature', page, x, y, width: 160, imagePath \}/);
  assert.match(app, /\{ kind: 'redact', regions \}/);
  assert.match(banner, /role="alert"/);
  assert.match(banner, /t\('draft\.title'\)/);
  assert.match(banner, /t\('draft\.body'/);
  assert.match(banner, /t\('draft\.restore'\)/);
  assert.match(banner, /t\('draft\.discard'\)/);
});

test('中英词条齐全且新增 CSS 遵守令牌/字号/无裸色规则', () => {
  const en = read('src/i18n/en.ts');
  const zh = read('src/i18n/zh.ts');
  for (const key of ['spread:', 'single:']) {
    assert.ok(en.includes(key), `en viewer 缺 ${key}`);
    assert.ok(zh.includes(key), `zh viewer 缺 ${key}`);
  }
  for (const key of ['title:', 'body:', 'restore:', 'discard:', 'restored:', 'discarded:', 'restoreFailed:']) {
    const inDraft = (src) => {
      const start = src.indexOf('draft: {');
      assert.ok(start > 0);
      return src.slice(start).includes(key);
    };
    assert.ok(inDraft(en), `en draft 缺 ${key}`);
    assert.ok(inDraft(zh), `zh draft 缺 ${key}`);
  }

  const css = read('src/styles/app.css');
  const spreadStartIdx = css.indexOf('.spread-row {');
  const spreadEndIdx = css.indexOf('.page {', spreadStartIdx);
  assert.ok(spreadStartIdx > 0 && spreadEndIdx > spreadStartIdx);
  const spreadBlock = css.slice(spreadStartIdx, spreadEndIdx);
  assert.match(spreadBlock, /display:\s*flex/);
  assert.match(spreadBlock, /gap:\s*24px/);

  const draftStartIdx = css.indexOf('.draft-recovery {');
  const draftBlock = css.slice(draftStartIdx, draftStartIdx + 1600);
  assert.ok(draftStartIdx > 0);
  assert.match(draftBlock, /border-radius:\s*var\(--radius-10\)/);
  assert.match(draftBlock, /font-size:\s*var\(--fs-(?:xs|sm|md|lg)\)/);

  for (const block of [spreadBlock, draftBlock]) {
    assert.doesNotMatch(block, /border-radius:\s*\d+px/);
    assert.doesNotMatch(block, /font-size:\s*(?:[0-9]|1[01])px/);
    assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
  }
});
