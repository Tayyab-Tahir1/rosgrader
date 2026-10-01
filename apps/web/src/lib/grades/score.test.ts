import { describe, expect, it } from "vitest";
import { computeFinalScore, formatDelta, formatPoints, round2 } from "./score";

const adj = (points: number, kind: "manual" | "late_penalty" = "manual") => ({ points, reason: "r", kind });

describe("computeFinalScore", () => {
  it("adds adjustments to the rubric score", () => {
    const r = computeFinalScore({ rubricScore: 8, adjustments: [adj(2), adj(-1, "late_penalty")], override: null });
    expect(r).toMatchObject({ adjustmentTotal: 1, computed: 9, final: 9, overridden: false });
  });

  it("an override replaces the computed total but keeps it visible", () => {
    const r = computeFinalScore({ rubricScore: 8, adjustments: [adj(2)], override: { value: 5, reason: "exception" } });
    expect(r).toMatchObject({ computed: 10, final: 5, overridden: true });
  });

  it("an override works even without a rubric grade", () => {
    expect(computeFinalScore({ rubricScore: null, adjustments: [], override: { value: 7, reason: "x" } }).final).toBe(7);
  });

  it("no grade and no override → no final score", () => {
    expect(computeFinalScore({ rubricScore: null, adjustments: [adj(3)], override: null })).toMatchObject({ computed: null, final: null });
  });

  it("never goes below 0 unless the task allows it", () => {
    expect(computeFinalScore({ rubricScore: 1, adjustments: [adj(-3)], override: null })).toMatchObject({ final: 0, clampedAtZero: true });
    expect(computeFinalScore({ rubricScore: 1, adjustments: [adj(-3)], override: null, allowNegative: true }).final).toBe(-2);
    expect(computeFinalScore({ rubricScore: 1, adjustments: [], override: { value: -4, reason: "x" } }).final).toBe(0);
  });

  it("rounds sums to 2 decimals (no float drift)", () => {
    expect(computeFinalScore({ rubricScore: 0.1, adjustments: [adj(0.2)], override: null }).final).toBe(0.3);
  });
});

describe("formatting", () => {
  it("formats points and deltas", () => {
    expect(formatPoints(9.5)).toBe("9.5");
    expect(formatPoints(null)).toBe("—");
    expect(formatDelta(2)).toBe("+2");
    expect(formatDelta(-1.5)).toBe("−1.5");
    expect(round2(-1.005)).toBe(-1.01);
  });
});
