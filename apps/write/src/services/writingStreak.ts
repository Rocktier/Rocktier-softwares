// Rocktier Write — 纯本地 28 天连续写作热力条（仅记录每日活跃字数，绝不联网）。

export const STREAK_STORAGE_KEY = "rocktier.write.dailyWords";

export interface StripDay {
  iso: string;
  words: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface WritingStrip {
  days: StripDay[];
  streak: number;
  activeDays: number;
}

export function dateISO(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function stripLevel(words: number): 0 | 1 | 2 | 3 | 4 {
  if (words <= 0) return 0;
  if (words < 200) return 1;
  if (words < 600) return 2;
  if (words < 1500) return 3;
  return 4;
}

export function readDailyWords(): Record<string, number> {
  try {
    const raw = localStorage.getItem(STREAK_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(k) && typeof v === "number" && Number.isFinite(v) && v >= 0) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function recordDailyWords(totalWords: number, now: Date = new Date()): Record<string, number> {
  const history = readDailyWords();
  if (totalWords <= 0) return history;
  const key = dateISO(now);
  if ((history[key] || 0) < totalWords) {
    history[key] = totalWords;
  }
  // 只留最近 90 天，防止本地存储无限增长
  const keys = Object.keys(history).sort();
  if (keys.length > 90) {
    for (const old of keys.slice(0, keys.length - 90)) delete history[old];
  }
  try {
    localStorage.setItem(STREAK_STORAGE_KEY, JSON.stringify(history));
  } catch {
    // 忽略存储配额受限
  }
  return history;
}

export function buildWritingStrip(
  history: Record<string, number>,
  endDate: Date = new Date(),
  count = 28,
): WritingStrip {
  const end = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
  const days: StripDay[] = [];
  let activeDays = 0;

  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(end);
    d.setDate(end.getDate() - i);
    const iso = dateISO(d);
    const words = history[iso] || 0;
    if (words > 0) activeDays += 1;
    days.push({ iso, words, level: stripLevel(words) });
  }

  let streak = 0;
  const cur = new Date(end);
  if (!(history[dateISO(cur)] > 0)) {
    cur.setDate(cur.getDate() - 1);
  }
  while (history[dateISO(cur)] > 0) {
    streak += 1;
    cur.setDate(cur.getDate() - 1);
  }

  return { days, streak, activeDays };
}
