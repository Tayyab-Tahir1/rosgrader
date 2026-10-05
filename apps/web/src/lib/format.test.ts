import { describe, expect, it } from "vitest";
import { formatDateTime, formatTallinnDate, parseTallinnDateEnd, tallinnDateInputValue } from "./format";

describe("formatDateTime", () => {
  it("formats in the course time zone (Europe/Tallinn)", () => {
    expect(formatDateTime(new Date("2026-09-30T10:05:00Z"))).toBe("30 Sep 2026, 13:05");
  });

  it("renders a dash for missing dates", () => {
    expect(formatDateTime(null)).toBe("—");
  });
});

describe("Tallinn dates (S33 round 3 M2)", () => {
  it("formats and fills a date input in Tallinn time, whatever the server's zone", () => {
    const lateUtc = new Date("2026-10-24T21:30:00Z"); // already 25 Oct in Tallinn
    expect(formatTallinnDate(lateUtc)).toBe("25 Oct 2026");
    expect(tallinnDateInputValue(lateUtc)).toBe("2026-10-25");
    expect(tallinnDateInputValue(new Date("2026-01-05T10:00:00Z"))).toBe("2026-01-05");
  });

  it("parses to the end of that Tallinn day, across both DST changes", () => {
    expect(parseTallinnDateEnd("2026-12-31")?.toISOString()).toBe("2026-12-31T21:59:59.999Z");
    expect(parseTallinnDateEnd("2026-07-01")?.toISOString()).toBe("2026-07-01T20:59:59.999Z");
    expect(parseTallinnDateEnd("2026-03-29")?.toISOString()).toBe("2026-03-29T20:59:59.999Z");
    expect(parseTallinnDateEnd("2026-10-25")?.toISOString()).toBe("2026-10-25T21:59:59.999Z");
    expect(tallinnDateInputValue(parseTallinnDateEnd("2026-10-25")!)).toBe("2026-10-25");
  });

  it("returns null for impossible or malformed dates", () => {
    for (const bad of ["2026-02-31", "2026-13-01", "2026-00-10", "2026-2-3", "abc", "", "2026-02-29"]) expect(parseTallinnDateEnd(bad)).toBeNull();
    expect(parseTallinnDateEnd("2028-02-29")).not.toBeNull();
  });
});
