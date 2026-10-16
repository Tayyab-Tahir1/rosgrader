import { describe, expect, it } from "vitest";
import { MAX_WEEKS, tallinnWeek, weeklyCounts } from "./weeks";

describe("tallinnWeek", () => {
  it("is the Monday of the week on the Tallinn calendar", () => {
    // Wednesday 9 Sep 2026
    expect(tallinnWeek(new Date("2026-09-09T12:00:00Z"))).toBe("2026-09-07");
    // Sunday 13 Sep, 23:30 Tallinn (UTC+3) is still that week
    expect(tallinnWeek(new Date("2026-09-13T20:30:00Z"))).toBe("2026-09-07");
    // Sunday 22:30 UTC is already Monday 14 Sep, 01:30 in Tallinn
    expect(tallinnWeek(new Date("2026-09-13T22:30:00Z"))).toBe("2026-09-14");
    // across the end of daylight saving time (25 Oct 2026)
    expect(tallinnWeek(new Date("2026-10-26T08:00:00Z"))).toBe("2026-10-26");
  });
});

describe("weeklyCounts", () => {
  it("counts per week from the first to the last, empty weeks included", () => {
    const { weeks, truncated } = weeklyCounts([
      new Date("2026-09-08T10:00:00Z"),
      new Date("2026-09-09T10:00:00Z"),
      new Date("2026-09-24T10:00:00Z"),
    ]);
    expect(truncated).toBe(false);
    expect(weeks).toEqual([
      { week: "2026-09-07", label: "7 Sep", count: 2 },
      { week: "2026-09-14", label: "14 Sep", count: 0 },
      { week: "2026-09-21", label: "21 Sep", count: 1 },
    ]);
  });

  it("keeps only the latest weeks, and says so", () => {
    const start = Date.parse("2026-01-05T10:00:00Z");
    const dates = Array.from({ length: MAX_WEEKS + 5 }, (_, i) => new Date(start + i * 7 * 86_400_000));
    const { weeks, truncated } = weeklyCounts(dates);
    expect(weeks).toHaveLength(MAX_WEEKS);
    expect(truncated).toBe(true);
    expect(weeks.at(-1)).toMatchObject({ count: 1 });
  });

  it("no gradings, no weeks", () => {
    expect(weeklyCounts([])).toEqual({ weeks: [], truncated: false });
  });
});
