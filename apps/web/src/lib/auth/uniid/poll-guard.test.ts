import { describe, expect, it } from "vitest";
import { PollLimiter, StepAuditOnce } from "./poll-guard";

describe("PollLimiter", () => {
  it("lets a poll through only when the minimum gap since the last one has passed, per attempt", () => {
    const limiter = new PollLimiter(300);
    expect(limiter.take("a", 1000)).toBe(true);
    expect(limiter.take("a", 1200)).toBe(false);
    expect(limiter.take("b", 1200)).toBe(true);
    expect(limiter.take("a", 1300)).toBe(true);
  });

  it("does not move the window on a refused poll, and forgets old attempts", () => {
    const limiter = new PollLimiter(300, 2);
    limiter.take("a", 1000);
    expect(limiter.take("a", 1299)).toBe(false);
    expect(limiter.take("a", 1300)).toBe(true);
    limiter.take("b", 1400);
    limiter.take("c", 1500);
    expect(limiter.size()).toBeLessThanOrEqual(2);
  });
});

describe("StepAuditOnce", () => {
  it("is true once per (attempt, step), whatever the caller claims to have seen, and again after the TTL", () => {
    const once = new StepAuditOnce(60_000);
    expect(once.firstTime("a", 3, 0)).toBe(true);
    expect(once.firstTime("a", 3, 1000)).toBe(false);
    expect(once.firstTime("a", 4, 1000)).toBe(true);
    expect(once.firstTime("b", 3, 1000)).toBe(true);
    expect(once.firstTime("a", 3, 70_000)).toBe(true);
  });

  it("stays bounded", () => {
    const once = new StepAuditOnce(60_000, 3);
    for (let i = 0; i < 10; i++) once.firstTime("a", i, i);
    expect(once.size()).toBeLessThanOrEqual(3);
  });
});
