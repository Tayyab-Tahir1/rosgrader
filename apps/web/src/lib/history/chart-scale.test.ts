import { describe, expect, it } from "vitest";
import { niceCeil, niceStep, niceTicks, pct, tickLabel } from "./chart-scale";

describe("niceCeil", () => {
  it("rounds up to 1, 2, 2.5 or 5 × 10^k", () => {
    expect([1, 1.2, 2, 2.1, 3, 7, 10, 11, 26, 99, 100, 101].map(niceCeil)).toEqual([1, 2, 2, 2.5, 5, 10, 10, 20, 50, 100, 100, 200]);
    expect(niceCeil(0.03)).toBe(0.05);
  });

  it("falls back to 1 for nothing to scale", () => {
    expect([0, -4, Number.NaN, Number.POSITIVE_INFINITY].map(niceCeil)).toEqual([1, 1, 1, 1]);
  });
});

describe("niceStep", () => {
  it("splits a span into about five nice intervals", () => {
    expect(niceStep(100)).toBe(20);
    expect(niceStep(10)).toBe(2);
    expect(niceStep(12)).toBe(2.5);
    expect(niceStep(1)).toBe(0.2);
  });

  it("keeps a count axis on whole numbers", () => {
    expect(niceStep(3, 5, true)).toBe(1);
    expect(niceStep(12, 5, true)).toBe(2);
    expect(niceStep(40, 5, true)).toBe(10);
  });
});

describe("niceTicks", () => {
  it("covers the data from 0 to the first major tick at or above it, with a minor tick between majors", () => {
    expect(niceTicks(100)).toEqual({ max: 100, step: 20, major: [0, 20, 40, 60, 80, 100], minor: [10, 30, 50, 70, 90] });
    expect(niceTicks(10.5)).toMatchObject({ max: 12.5, step: 2.5, major: [0, 2.5, 5, 7.5, 10, 12.5] });
    expect(niceTicks(87)).toMatchObject({ max: 100, step: 20 });
  });

  it("counts: whole-number ticks only, and no half-step minor ticks on a step of 1", () => {
    expect(niceTicks(3, { integer: true })).toEqual({ max: 3, step: 1, major: [0, 1, 2, 3], minor: [] });
    expect(niceTicks(1, { integer: true })).toMatchObject({ max: 1, major: [0, 1] });
    expect(niceTicks(17, { integer: true })).toMatchObject({ max: 20, step: 5 });
    expect(niceTicks(12, { integer: true })).toMatchObject({ max: 12, step: 2 });
  });

  it("an empty axis still has a range", () => {
    expect(niceTicks(0)).toMatchObject({ max: 1, major: [0, 0.2, 0.4, 0.6, 0.8, 1] });
    expect(niceTicks(0, { integer: true })).toMatchObject({ max: 1, major: [0, 1] });
  });
});

describe("tickLabel and pct", () => {
  it("labels without float noise", () => {
    expect([0.1 + 0.2, 2.5, 100, 1 / 3].map(tickLabel)).toEqual(["0.3", "2.5", "100", "0.33"]);
  });

  it("places a value on the axis as a clamped percentage", () => {
    expect(pct(5, 20)).toBe(25);
    expect(pct(30, 20)).toBe(100);
    expect(pct(-1, 20)).toBe(0);
    expect(pct(3, 0)).toBe(0);
  });
});
