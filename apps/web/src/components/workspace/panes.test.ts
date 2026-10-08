import { describe, expect, it } from "vitest";
import { clampPane, formatPanes, PANE_LIMITS, parsePanes } from "./panes";

describe("pane widths (S36)", () => {
  it("round-trips through the cookie value", () => {
    expect(parsePanes(formatPanes({ files: 220, sheet: 480 }))).toEqual({ files: 220, sheet: 480 });
    expect(formatPanes({ files: null, sheet: 400 })).toBe(".400");
    expect(parsePanes(".400")).toEqual({ files: null, sheet: 400 });
  });

  it("falls back to the defaults, part by part, for anything malformed", () => {
    expect(parsePanes(undefined)).toEqual({ files: null, sheet: null });
    expect(parsePanes("abc.-5")).toEqual({ files: null, sheet: null });
    expect(parsePanes("220.1e9")).toEqual({ files: 220, sheet: null });
  });

  it("keeps widths inside the limits", () => {
    expect(parsePanes("10.99999")).toEqual({ files: PANE_LIMITS.files.min, sheet: null });
    expect(parsePanes("90.9000")).toEqual({ files: PANE_LIMITS.files.min, sheet: PANE_LIMITS.sheet.max });
    expect(clampPane("files", 5000)).toBe(PANE_LIMITS.files.max);
    expect(clampPane("sheet", 12.6)).toBe(PANE_LIMITS.sheet.min);
  });
});
