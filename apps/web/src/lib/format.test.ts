import { describe, expect, it } from "vitest";
import { formatDateTime } from "./format";

describe("formatDateTime", () => {
  it("formats in the course time zone (Europe/Tallinn)", () => {
    expect(formatDateTime(new Date("2026-09-30T10:05:00Z"))).toBe("30 Sep 2026, 13:05");
  });

  it("renders a dash for missing dates", () => {
    expect(formatDateTime(null)).toBe("—");
  });
});
