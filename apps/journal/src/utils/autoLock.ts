// Journal 自动上锁与一键老板键（纯工具层，方便 Node 与前端共用）。

export type AutoLockMode = "off" | "1m" | "5m" | "15m" | "blur";

export const AUTO_LOCK_STORAGE_KEY = "rocktier.journal.autolock";
export const AUTO_LOCK_EVENT = "journal:autolock-changed";
export const AUTO_LOCK_MODES: readonly AutoLockMode[] = ["off", "1m", "5m", "15m", "blur"];

export function parseAutoLockMode(raw: string | null | undefined): AutoLockMode {
  if (raw === "1m" || raw === "5m" || raw === "15m" || raw === "blur") return raw;
  return "off";
}

export function readAutoLockMode(): AutoLockMode {
  try {
    return parseAutoLockMode(localStorage.getItem(AUTO_LOCK_STORAGE_KEY));
  } catch {
    return "off";
  }
}

export function writeAutoLockMode(mode: AutoLockMode): void {
  try {
    localStorage.setItem(AUTO_LOCK_STORAGE_KEY, mode);
  } catch {
    // 隐私模式或存储受限时降级为本次会话生效
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AUTO_LOCK_EVENT, { detail: mode }));
  }
}

export function autoLockIdleMs(mode: AutoLockMode): number | null {
  if (mode === "1m") return 60_000;
  if (mode === "5m") return 300_000;
  if (mode === "15m") return 900_000;
  return null;
}

/** 一键老板键：Cmd/Ctrl + Shift + L 立即上锁回锁屏。 */
export function isQuickLockShortcut(e: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}): boolean {
  return (
    !!(e.metaKey || e.ctrlKey) &&
    !!e.shiftKey &&
    !e.altKey &&
    e.key.toLowerCase() === "l"
  );
}
