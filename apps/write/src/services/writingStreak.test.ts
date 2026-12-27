import { describe, it, expect } from "vitest";
import { buildWritingStrip, stripLevel } from "./writingStreak";

describe("writingStreak", () => {
  it("classifies daily word volume into 5 intensity levels", () => {
    expect(stripLevel(0)).toBe(0);
    expect(stripLevel(100)).toBe(1);
    expect(stripLevel(350)).toBe(2);
    expect(stripLevel(900)).toBe(3);
    expect(stripLevel(2000)).toBe(4);
  });

  it("builds a 28-day strip with accurate streak and active days", () => {
    const end = new Date(2026, 11, 27);
    const strip = buildWritingStrip(
      {
        "2026-12-27": 1600,
        "2026-12-26": 500,
        "2026-12-25": 150,
      },
      end,
      28,
    );
    expect(strip.days).toHaveLength(28);
    expect(strip.activeDays).toBe(3);
    expect(strip.streak).toBe(3);
    expect(strip.days[27].iso).toBe("2026-12-27");
    expect(strip.days[27].level).toBe(4);
  });
});
