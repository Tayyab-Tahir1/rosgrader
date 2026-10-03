import { describe, expect, it } from "vitest";
import { CODE_ZOOMS } from "@/lib/db/appearance-values";
import { BASE_FONT_PX, BASE_LINE_PX, codeMetrics, lineAt, readingAnchor, scrollTopForLine } from "./code-lines";

describe("code metrics", () => {
  it("is the old 0.78rem / 20 px at 100 %", () => {
    expect(codeMetrics(100)).toEqual({ fontPx: BASE_FONT_PX, linePx: BASE_LINE_PX });
    expect(BASE_LINE_PX).toBe(20);
    expect(BASE_FONT_PX).toBeCloseTo(12.48);
  });

  it.each(CODE_ZOOMS.map((z) => [z]))("at %i %% the line height is a whole number of px and grows with the zoom", (zoom) => {
    const { fontPx, linePx } = codeMetrics(zoom);
    expect(Number.isInteger(linePx)).toBe(true);
    expect(linePx).toBe(Math.round((20 * zoom) / 100));
    expect(fontPx).toBeCloseTo((12.48 * zoom) / 100, 2);
    expect(linePx).toBeGreaterThan(fontPx);
  });

  it("is monotonic over the presets", () => {
    const lines = CODE_ZOOMS.map((z) => codeMetrics(z).linePx);
    expect([...lines].sort((a, b) => a - b)).toEqual(lines);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("an invalid zoom falls back to 100 %", () => {
    expect(codeMetrics(Number.NaN)).toEqual(codeMetrics(100));
    expect(codeMetrics(1000)).toEqual(codeMetrics(100));
  });

  it.each(CODE_ZOOMS.map((z) => [z]))("line → scrollTop → line round-trips at %i %%", (zoom) => {
    const { linePx } = codeMetrics(zoom);
    for (const line of [1, 2, 37, 400]) {
      const top = scrollTopForLine(line, linePx, 8);
      expect(top).toBe(8 + (line - 1) * linePx);
      expect(lineAt(top, linePx, 8)).toBe(line);
    }
    expect(scrollTopForLine(1, linePx, 8, 300)).toBe(0); // centred near the top clamps at 0
    expect(scrollTopForLine(50, linePx, 8, 300)).toBe(8 + 49 * linePx - 150);
  });
});

describe("readingAnchor", () => {
  // a 300 px pane of 20 px rows, padded by 8 px
  it("keeps a jump target that still sits mid-pane", () => {
    const top = scrollTopForLine(50, 20, 8, 300);
    expect(readingAnchor(top, 300, 20, 8, 50)).toEqual({ line: 50, centred: true });
  });

  it("falls back to the top line once the reader has scrolled away from it", () => {
    const top = scrollTopForLine(200, 20, 8, 300);
    expect(readingAnchor(top, 300, 20, 8, 50)).toEqual({ line: lineAt(top, 20, 8), centred: false });
    expect(readingAnchor(top, 300, 20, 8, null)).toEqual({ line: lineAt(top, 20, 8), centred: false });
  });
});
