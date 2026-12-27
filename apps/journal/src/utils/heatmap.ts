// Journal 纯本地 365 天年度写作与情绪像素热力图数据构建（不解密正文，只读 list_diaries 摘要）。

export interface HeatmapEntryLike {
  word_count: number;
  mood: string | null;
}

export interface HeatmapCell {
  iso: string;
  words: number;
  level: 0 | 1 | 2 | 3 | 4;
  mood: string | null;
}

export interface YearHeatmapData {
  cells: HeatmapCell[];
  weeks: number;
  activeDays: number;
  currentStreak: number;
}

function toISO(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function heatmapLevel(words: number): 0 | 1 | 2 | 3 | 4 {
  if (words <= 0) return 0;
  if (words < 100) return 1;
  if (words < 300) return 2;
  if (words < 800) return 3;
  return 4;
}

/**
 * 构建截止到 endDate 的 N 周（默认 52 周 = 364 天）按列展开像素热力图。
 * 网格从周日对齐到周六（或至 endDate），保证星期行对齐。
 */
export function buildYearHeatmap(
  entries: Record<string, HeatmapEntryLike>,
  endDate: Date = new Date(),
  weeks = 52,
): YearHeatmapData {
  const end = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
  const totalDays = Math.max(7, weeks * 7);
  const start = new Date(end);
  start.setDate(end.getDate() - (totalDays - 1));

  const cells: HeatmapCell[] = [];
  let activeDays = 0;

  for (let i = 0; i < totalDays; i += 1) {
    const cur = new Date(start);
    cur.setDate(start.getDate() + i);
    const iso = toISO(cur);
    const hit = entries[iso];
    const words = hit ? Math.max(0, hit.word_count) : 0;
    if (hit) activeDays += 1;
    cells.push({
      iso,
      words,
      level: hit ? Math.max(1, heatmapLevel(words)) as 1 | 2 | 3 | 4 : 0,
      mood: hit ? hit.mood : null,
    });
  }

  // 计算截止到今天（或昨天）的连续写作天数
  let currentStreak = 0;
  const cursor = new Date(end);
  if (!entries[toISO(cursor)]) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (entries[toISO(cursor)]) {
    currentStreak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  return { cells, weeks, activeDays, currentStreak };
}
