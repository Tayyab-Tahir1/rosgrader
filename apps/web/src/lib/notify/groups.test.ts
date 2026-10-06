import { describe, expect, it } from "vitest";
import { groupByPeriod } from "./groups";

// 2026-10-06 12:00 in Tallinn (UTC+3 in summer time)
const NOW = new Date("2026-10-06T09:00:00Z");
const item = (iso: string, read = true) => ({ createdAt: new Date(iso), readAt: read ? new Date(iso) : null, iso });

describe("groupByPeriod", () => {
  it("Today, Yesterday, Earlier this week, then one group per month, newest first, in Tallinn days", () => {
    const items = [
      item("2026-10-06T08:00:00Z"),
      item("2026-10-05T21:30:00Z"), // 00:30 on 6 Oct in Tallinn: today, not yesterday
      item("2026-10-05T10:00:00Z"),
      item("2026-10-01T10:00:00Z"),
      item("2026-09-29T10:00:00Z"), // 7 days back: no longer this week
      item("2026-09-02T10:00:00Z"),
      item("2026-08-15T10:00:00Z"),
    ];
    const groups = groupByPeriod(items, NOW);
    expect(groups.map((g) => [g.label, g.items.map((i) => i.iso.slice(0, 13))])).toEqual([
      ["Today", ["2026-10-06T08", "2026-10-05T21"]],
      ["Yesterday", ["2026-10-05T10"]],
      ["Earlier this week", ["2026-10-01T10"]],
      ["September 2026", ["2026-09-29T10", "2026-09-02T10"]],
      ["August 2026", ["2026-08-15T10"]],
    ]);
  });

  it("opens the recent groups and any older one that still holds something unread", () => {
    const groups = groupByPeriod([item("2026-10-06T08:00:00Z"), item("2026-09-02T10:00:00Z", false), item("2026-08-15T10:00:00Z")], NOW);
    expect(groups.map((g) => [g.label, g.open, g.unread])).toEqual([
      ["Today", true, 0],
      ["September 2026", true, 1],
      ["August 2026", false, 0],
    ]);
  });

  it("puts a notification dated after now in Today, and splits months across the new year", () => {
    const groups = groupByPeriod([item("2026-10-06T20:00:00Z"), item("2026-01-03T10:00:00Z"), item("2025-12-30T10:00:00Z")], NOW);
    expect(groups.map((g) => g.label)).toEqual(["Today", "January 2026", "December 2025"]);
  });

  it("counts Tallinn calendar days across the October clock change", () => {
    // clocks go back on 25 Oct 2026 (UTC+3 → UTC+2): 20:30Z on the 24th is 23:30 that day, "yesterday" seen from 23:30 on the 25th (21:30Z)
    const groups = groupByPeriod([item("2026-10-25T21:00:00Z"), item("2026-10-24T20:30:00Z")], new Date("2026-10-25T21:30:00Z"));
    expect(groups.map((g) => [g.label, g.items.length])).toEqual([
      ["Today", 1],
      ["Yesterday", 1],
    ]);
  });

  it("is empty for no notifications", () => {
    expect(groupByPeriod([], NOW)).toEqual([]);
  });
});
