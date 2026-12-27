import { useState, useEffect, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t as lookupT, tp } from "../i18n";
import { useTranslation } from "../hooks/useTranslation";
import { moodStats, topWords, type WordCount } from "../utils/insights";
import { buildYearHeatmap } from "../utils/heatmap";
import MoodIcon from "./MoodIcon";

interface DiarySummary {
  date: string;
  title?: string;
  word_count: number;
  has_images: boolean;
  mood: string | null;
  custom_mood: string | null;
}

interface Props {
  onDateSelect: (date: string) => void;
}

export default function Calendar({ onDateSelect }: Props) {
  const { t, locale } = useTranslation();
  const [currentMonth, setCurrentMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [entries, setEntries] = useState<Record<string, DiarySummary>>({});
  const [loading, setLoading] = useState(true);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [wordStats, setWordStats] = useState<WordCount[] | null>(null);
  const [computing, setComputing] = useState(false);

  useEffect(() => {
    setLoading(true);
    // 换月后旧词频不再对应当前视图；留着会让人以为统计的是这个月。
    setWordStats(null);
    invoke<DiarySummary[]>("list_diaries")
      .then((list) => {
        const map: Record<string, DiarySummary> = {};
        for (const e of list) {
          map[e.date] = e;
        }
        setEntries(map);
      })
      .catch(() => {
        setEntries({});
      })
      .finally(() => setLoading(false));
  }, [currentMonth]);

  const handlePrev = () => {
    setCurrentMonth(({ year, month }) => {
      if (month === 0) return { year: year - 1, month: 11 };
      return { year, month: month - 1 };
    });
  };

  const handleNext = () => {
    setCurrentMonth(({ year, month }) => {
      if (month === 11) return { year: year + 1, month: 0 };
      return { year, month: month + 1 };
    });
  };

  const handleDayClick = (dateStr: string) => {
    setSelectedDate(dateStr);
    onDateSelect(dateStr);
  };

  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  const firstDay = new Date(currentMonth.year, currentMonth.month, 1);
  const lastDay = new Date(currentMonth.year, currentMonth.month + 1, 0);
  const startWeekday = firstDay.getDay();
  const daysInMonth = lastDay.getDate();

  const monthName = firstDay.toLocaleDateString(locale, { month: "long", year: "numeric" });

  const dayNames = ["S", "M", "T", "W", "T", "F", "S"];

  const cells: Array<{ date?: string; day?: number }> = [];
  for (let i = 0; i < startWeekday; i++) {
    cells.push({});
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${currentMonth.year}-${String(currentMonth.month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    cells.push({ date: dateStr, day: d });
  }

  const selectedEntry = selectedDate ? entries[selectedDate] : null;
  const monthMoods = useMemo(() => moodStats(Object.values(entries)), [entries]);
  const heatmap = useMemo(() => buildYearHeatmap(entries), [entries]);

  /* 词频是懒加载：list_diaries 只有摘要，正文要逐篇解密。
     打开日历就解密整月没必要 —— 点一下才算，失败也不影响日历本体。 */
  const computeWords = async () => {
    if (computing) return;
    setComputing(true);
    try {
      const dates = cells.filter((c) => c.date && entries[c.date]).map((c) => c.date!);
      const bodies = await Promise.all(
        dates.map((date) =>
          invoke<{ content: string } | null>("load_diary", { date }).catch(() => null),
        ),
      );
      setWordStats(topWords(bodies.map((b) => b?.content || ""), 8));
    } catch {
      setWordStats([]);
    } finally {
      setComputing(false);
    }
  };

  return (
    <div className="calendar-view">
      <div className="calendar-header">
        <h2>{monthName}</h2>
        <div className="calendar-nav">
          <button onClick={handlePrev} className="calendar-nav-btn" aria-label={t("calendar.prevMonth")}>‹</button>
          <button onClick={() => {
            const now = new Date();
            setCurrentMonth({ year: now.getFullYear(), month: now.getMonth() });
            setSelectedDate(todayStr);
            onDateSelect(todayStr);
          }} className="calendar-today-btn">{t("calendar.today")}</button>
          <button onClick={handleNext} className="calendar-nav-btn" aria-label={t("calendar.nextMonth")}>›</button>
        </div>
      </div>

      <div className="calendar-grid">
        {dayNames.map((dn, i) => (
          <div key={`dn-${i}`} className="calendar-day-name">{dn}</div>
        ))}
        {cells.map((cell, idx) => {
          if (!cell.day) {
            return <div key={`empty-${idx}`} className="calendar-cell empty" />;
          }
          const entry = entries[cell.date!];
          const isToday = cell.date === todayStr;
          const isSelected = cell.date === selectedDate;
          const density = entry ? densityLevel(entry.word_count) : 0;

          return (
            <button
              key={cell.date}
              className={`calendar-cell ${isToday ? "today" : ""} ${isSelected ? "selected" : ""} ${entry ? "has-entry" : ""}`}
              onClick={() => handleDayClick(cell.date!)}
            >
              <span className="calendar-day-num">{cell.day}</span>
              {entry && (
                <>
                  <span className={`calendar-dot density-${density}`} />
                  {entry.mood && <span className="calendar-mood"><MoodIcon mood={entry.mood} size={16} /></span>}
                </>
              )}
            </button>
          );
        })}
      </div>

      {selectedDate && (
        <div className="calendar-detail">
          <h3>{formatDate(selectedDate, locale)}</h3>
          {selectedEntry ? (
            <div className="calendar-entry-summary">
              {selectedEntry.title && <p className="calendar-entry-title">{selectedEntry.title}</p>}
              <p className="calendar-entry-words">{tp("calendar.words", selectedEntry.word_count)}</p>
              {selectedEntry.mood && (
                <p className="calendar-entry-mood">
                  {t("calendar.mood", {
                    m:
                      selectedEntry.mood === "custom" && selectedEntry.custom_mood
                        ? selectedEntry.custom_mood
                        : moodLabel(selectedEntry.mood),
                  })}
                </p>
              )}
            </div>
          ) : (
            <p className="calendar-no-entry">{t("calendar.noEntry")}</p>
          )}
          <button className="calendar-open-btn" onClick={() => onDateSelect(selectedDate)}>
            {t("calendar.openEditor")}
          </button>
        </div>
      )}

      <section className="insights-panel" aria-label={t("calendar.insights")}>
        <h3>{t("calendar.insights")}</h3>
        <div className="year-heatmap" aria-label={t("calendar.yearHeatmap")}>
          <div className="hm-head">
            <h4>{t("calendar.yearHeatmap")}</h4>
            <span className="hm-summary">
              {t("calendar.heatmapSummary", {
                days: heatmap.activeDays,
                streak: heatmap.currentStreak,
              })}
            </span>
          </div>
          <div className="hm-scroll">
            <div className="hm-grid" role="grid" aria-label={t("calendar.yearHeatmap")}>
              {heatmap.cells.map((cell) => (
                <button
                  key={cell.iso}
                  type="button"
                  className={`hm-cell hm-l${cell.level}`}
                  title={
                    cell.words > 0
                      ? `${cell.iso} · ${tp("calendar.words", cell.words)}${cell.mood ? ` · ${moodLabel(cell.mood)}` : ""}`
                      : cell.iso
                  }
                  aria-label={cell.iso}
                  onClick={() => handleDayClick(cell.iso)}
                />
              ))}
            </div>
          </div>
          <div className="hm-legend" aria-hidden="true">
            <span>{t("calendar.heatmapLess")}</span>
            <i className="hm-swatch hm-l0" />
            <i className="hm-swatch hm-l1" />
            <i className="hm-swatch hm-l2" />
            <i className="hm-swatch hm-l3" />
            <i className="hm-swatch hm-l4" />
            <span>{t("calendar.heatmapMore")}</span>
          </div>
        </div>
        <div className="insights-cols">
          <div className="insights-moods">
            <h4>{t("calendar.moodMix")}</h4>
            {monthMoods.length === 0 ? (
              <p className="insights-empty">{t("calendar.noMoods")}</p>
            ) : (
              <ul>
                {monthMoods.map((m) => (
                  <li key={m.mood}>
                    <span className="insights-mood-name">
                      {m.mood === "custom" ? t("mood.custom") : moodLabel(m.mood)}
                    </span>
                    <span className="insights-bar">
                      <i style={{ width: `${Math.round((m.count / monthMoods[0].count) * 100)}%` }} />
                    </span>
                    <span className="insights-count">{m.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="insights-words">
            <h4>{t("calendar.topWords")}</h4>
            {wordStats === null ? (
              <p className="insights-empty">{t("calendar.noWords")}</p>
            ) : wordStats.length === 0 ? (
              <p className="insights-empty">{t("calendar.wordsFailed")}</p>
            ) : (
              <ul className="insights-word-list">
                {wordStats.map((w) => (
                  <li key={w.word}>
                    <span className="insights-word">{w.word}</span>
                    <span className="insights-count">{tp("calendar.wordTimes", w.count)}</span>
                  </li>
                ))}
              </ul>
            )}
            <button
              className="insights-compute"
              onClick={computeWords}
              disabled={computing || loading || Object.keys(entries).length === 0}
            >
              {computing ? t("calendar.computing") : t("calendar.computeWords")}
            </button>
          </div>
        </div>
      </section>

      {loading && <div className="calendar-loading">{t("common.loading")}</div>}
    </div>
  );
}

function densityLevel(wordCount: number): number {
  if (wordCount === 0) return 0;
  if (wordCount < 100) return 1;
  if (wordCount < 300) return 2;
  if (wordCount < 800) return 3;
  return 4;
}

function moodLabel(mood: string): string {
  return lookupT("mood." + mood);
}

function formatDate(iso: string, locale: string): string {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString(locale, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
}
