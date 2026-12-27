// Local 60-second auto-draft recovery (pure storage/validation helpers).
//
// The diagram editor keeps its annotations inside the backend document until
// the user saves. If the app quits unexpectedly, those unsaved annotations are
// gone. Every 60 seconds the UI snapshots the annotation operations applied in
// this session plus any pending redaction rectangles into a namespaced
// localStorage slot keyed by the document path. Opening the same document
// again offers to restore that draft; nothing is ever written to the user's
// PDF silently and the saved file on disk is never modified by recovery.
//
// localStorage is the app's existing persistence layer (theme, language,
// recent files), so this follows that architecture and works in browser dev
// builds as well as Tauri. No imports at runtime so `node --test` can import
// this module directly.

export const DRAFT_VERSION = 1 as const;
/** Auto-save cadence: 60 seconds. */
export const DRAFT_INTERVAL_MS = 60_000;
/** Family storage namespace (family-check storage-key-namespace). */
export const DRAFT_STORAGE_PREFIX = 'rocktier.pdf.draft.';

export interface DraftMarkupRect {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DraftRedactRect {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DraftRedactRegion {
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type DraftAnnotationOp =
  | {
      kind: 'markup';
      markupKind: 'highlight' | 'underline' | 'strikeout';
      rect: DraftMarkupRect;
      color: [number, number, number];
      opacity: number;
    }
  | {
      kind: 'note';
      page: number;
      x: number;
      y: number;
      text: string;
      color: [number, number, number];
    }
  | {
      kind: 'signature';
      page: number;
      x: number;
      y: number;
      width: number;
      imagePath: string;
    }
  | {
      kind: 'redact';
      regions: DraftRedactRegion[];
    };

export interface DraftState {
  version: typeof DRAFT_VERSION;
  /** Absolute path of the document this draft belongs to. */
  path: string;
  /** Last local snapshot time (ms since epoch). */
  savedAt: number;
  /** Fingerprint of the source file when the draft started. */
  fileSize: number;
  pageCount: number;
  /** True when the backend document had unsaved changes at snapshot time. */
  dirty: boolean;
  /** Reading state, restored with the draft when possible. */
  currentPage: number;
  zoom: number;
  spread: boolean;
  /** Annotation operations applied since the last successful save. */
  annotations: DraftAnnotationOp[];
  /** Redaction rectangles drawn but not yet applied. */
  pendingRedactRects: DraftRedactRect[];
}

export interface DraftDocumentFingerprint {
  path: string;
  pageCount: number;
  fileSize: number;
}

export interface DraftCounts {
  annotations: number;
  redactions: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && Math.floor(value) === value;
}

function isRect(value: unknown): value is DraftMarkupRect {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return (
    isNonNegativeInt(r.page) &&
    isFiniteNumber(r.x) &&
    isFiniteNumber(r.y) &&
    isFiniteNumber(r.width) &&
    isFiniteNumber(r.height) &&
    r.width >= 0 &&
    r.height >= 0
  );
}

function isRgb(value: unknown): value is [number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => isFiniteNumber(n) && n >= 0 && n <= 255)
  );
}

function isRedactRegion(value: unknown): value is DraftRedactRegion {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return (
    isNonNegativeInt(r.pageIndex) &&
    isFiniteNumber(r.x) &&
    isFiniteNumber(r.y) &&
    isFiniteNumber(r.width) &&
    isFiniteNumber(r.height) &&
    r.width >= 0 &&
    r.height >= 0
  );
}

function parseAnnotationOp(value: unknown): DraftAnnotationOp | null {
  if (!value || typeof value !== 'object') return null;
  const op = value as Record<string, unknown>;
  switch (op.kind) {
    case 'markup': {
      const kind = op.markupKind;
      if (kind !== 'highlight' && kind !== 'underline' && kind !== 'strikeout') return null;
      const rect = op.rect;
      const color = op.color;
      if (!isRect(rect) || !isRgb(color) || !isFiniteNumber(op.opacity)) return null;
      return {
        kind: 'markup',
        markupKind: kind,
        rect: {
          page: rect.page,
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
        },
        color: [color[0], color[1], color[2]],
        opacity: op.opacity,
      };
    }
    case 'note': {
      const color = op.color;
      if (
        !isNonNegativeInt(op.page) ||
        !isFiniteNumber(op.x) ||
        !isFiniteNumber(op.y) ||
        typeof op.text !== 'string' ||
        !isRgb(color)
      ) {
        return null;
      }
      return {
        kind: 'note',
        page: op.page,
        x: op.x,
        y: op.y,
        text: op.text,
        color: [color[0], color[1], color[2]],
      };
    }
    case 'signature': {
      if (
        !isNonNegativeInt(op.page) ||
        !isFiniteNumber(op.x) ||
        !isFiniteNumber(op.y) ||
        !isFiniteNumber(op.width) ||
        op.width <= 0 ||
        typeof op.imagePath !== 'string' ||
        op.imagePath.length === 0
      ) {
        return null;
      }
      return {
        kind: 'signature',
        page: op.page,
        x: op.x,
        y: op.y,
        width: op.width,
        imagePath: op.imagePath,
      };
    }
    case 'redact': {
      const regions = op.regions;
      if (!Array.isArray(regions) || regions.length === 0) return null;
      if (!regions.every(isRedactRegion)) return null;
      return {
        kind: 'redact',
        regions: regions.map((r) => ({
          pageIndex: r.pageIndex,
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
        })),
      };
    }
    default:
      return null;
  }
}

/** Validate untrusted JSON (manual edits, old/corrupt versions) into a draft. */
export function parseDraft(raw: unknown): DraftState | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.version !== DRAFT_VERSION) return null;
  if (typeof o.path !== 'string' || o.path.trim().length === 0) return null;
  if (!isFiniteNumber(o.savedAt) || o.savedAt <= 0) return null;
  if (!isFiniteNumber(o.fileSize) || o.fileSize < 0) return null;
  if (!isNonNegativeInt(o.pageCount) || o.pageCount <= 0) return null;
  if (!Array.isArray(o.annotations)) return null;
  const annotations: DraftAnnotationOp[] = [];
  for (const item of o.annotations) {
    const op = parseAnnotationOp(item);
    if (!op) return null;
    annotations.push(op);
  }
  if (!Array.isArray(o.pendingRedactRects)) return null;
  const pendingRedactRects: DraftRedactRect[] = [];
  for (const item of o.pendingRedactRects) {
    if (!isRect(item)) return null;
    pendingRedactRects.push({
      page: item.page,
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
    });
  }
  const currentPage = isNonNegativeInt(o.currentPage) ? o.currentPage : 0;
  const zoom = isFiniteNumber(o.zoom) && o.zoom > 0 ? o.zoom : 1;
  return {
    version: DRAFT_VERSION,
    path: o.path,
    savedAt: o.savedAt,
    fileSize: o.fileSize,
    pageCount: o.pageCount,
    dirty: o.dirty === true,
    currentPage,
    zoom,
    spread: o.spread === true,
    annotations,
    pendingRedactRects,
  };
}

function resolveStorage(storage?: StorageLike): StorageLike | null {
  if (storage) return storage;
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* storage unavailable */
  }
  return null;
}

/** Stable per-document key (djb2 hash of the absolute path). */
export function draftStorageKey(path: string): string {
  let hash = 5381;
  for (let i = 0; i < path.length; i += 1) {
    hash = ((hash << 5) + hash) ^ path.charCodeAt(i);
  }
  return `${DRAFT_STORAGE_PREFIX}${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/** Read and validate the draft for a path. Corrupt/unavailable → null. */
export function readDraft(path: string, storage?: StorageLike): DraftState | null {
  const store = resolveStorage(storage);
  if (!store || !path) return null;
  try {
    const raw = store.getItem(draftStorageKey(path));
    if (!raw) return null;
    const draft = parseDraft(JSON.parse(raw));
    if (!draft || draft.path !== path) return null;
    return draft;
  } catch {
    return null;
  }
}

/** Persist a draft. Storage quota/availability failures degrade silently. */
export function writeDraft(draft: DraftState, storage?: StorageLike): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  const valid = parseDraft(draft);
  if (!valid) return false;
  try {
    store.setItem(draftStorageKey(draft.path), JSON.stringify(valid));
    return true;
  } catch {
    return false;
  }
}

/** Remove the local draft for a path (save succeeded / user discarded). */
export function clearDraft(path: string, storage?: StorageLike): void {
  const store = resolveStorage(storage);
  if (!store || !path) return;
  try {
    store.removeItem(draftStorageKey(path));
  } catch {
    /* ignore */
  }
}

/** Build a snapshot from the current editor state. */
export function buildDraft(input: {
  doc: DraftDocumentFingerprint & { dirty: boolean };
  savedAt: number;
  currentPage: number;
  zoom: number;
  spread: boolean;
  annotations: DraftAnnotationOp[];
  pendingRedactRects: DraftRedactRect[];
}): DraftState {
  return {
    version: DRAFT_VERSION,
    path: input.doc.path,
    savedAt: input.savedAt,
    fileSize: input.doc.fileSize,
    pageCount: input.doc.pageCount,
    dirty: input.doc.dirty,
    currentPage: input.currentPage,
    zoom: input.zoom,
    spread: input.spread,
    annotations: input.annotations,
    pendingRedactRects: input.pendingRedactRects,
  };
}

/** Count the recoverable content shown in the banner. */
export function draftCounts(draft: DraftState): DraftCounts {
  return {
    annotations: draft.annotations.length,
    redactions: draft.pendingRedactRects.length,
  };
}

export function hasDraftContent(draft: DraftState): boolean {
  return draft.annotations.length > 0 || draft.pendingRedactRects.length > 0;
}

/**
 * A draft only applies to the same document revision: same path and the same
 * page count / byte size fingerprint (or unknown size on either side). A draft
 * written by an unsaved session is by definition newer than what is on disk.
 */
export function draftMatchesDocument(
  draft: DraftState,
  doc: DraftDocumentFingerprint,
): boolean {
  if (draft.path !== doc.path) return false;
  if (draft.pageCount !== doc.pageCount) return false;
  if (draft.fileSize > 0 && doc.fileSize > 0 && draft.fileSize !== doc.fileSize) return false;
  return true;
}

/**
 * Offer recovery when a stored draft matches the freshly opened document and
 * either has unsaved changes or restorable annotation content.
 */
export function shouldOfferRecovery(
  draft: DraftState | null,
  doc: DraftDocumentFingerprint,
): draft is DraftState {
  if (!draft) return false;
  if (!draftMatchesDocument(draft, doc)) return false;
  return draft.dirty || hasDraftContent(draft);
}

/** Compare a draft against a known save timestamp (newer draft wins). */
export function isDraftNewerThan(draft: DraftState, savedAt: number): boolean {
  return draft.savedAt > savedAt;
}

export interface DraftReplayHandlers {
  markup(
    kind: 'highlight' | 'underline' | 'strikeout',
    rect: DraftMarkupRect,
    color: [number, number, number],
    opacity: number,
  ): Promise<void>;
  note(
    page: number,
    x: number,
    y: number,
    text: string,
    color: [number, number, number],
  ): Promise<void>;
  signature(
    page: number,
    x: number,
    y: number,
    width: number,
    imagePath: string,
  ): Promise<void>;
  redact(regions: DraftRedactRegion[]): Promise<void>;
}

/**
 * Replay the journaled annotation operations in order. If any operation fails,
 * the error propagates with `applied` telling the caller how far it got so the
 * original local draft is never silently dropped.
 */
export async function replayDraftAnnotations(
  annotations: DraftAnnotationOp[],
  handlers: DraftReplayHandlers,
): Promise<{ applied: number }> {
  let applied = 0;
  for (const op of annotations) {
    switch (op.kind) {
      case 'markup':
        await handlers.markup(op.markupKind, op.rect, op.color, op.opacity);
        break;
      case 'note':
        await handlers.note(op.page, op.x, op.y, op.text, op.color);
        break;
      case 'signature':
        await handlers.signature(op.page, op.x, op.y, op.width, op.imagePath);
        break;
      case 'redact':
        await handlers.redact(op.regions);
        break;
    }
    applied += 1;
  }
  return { applied };
}
