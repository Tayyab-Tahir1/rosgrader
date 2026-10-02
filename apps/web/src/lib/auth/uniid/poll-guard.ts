/**
 * In-memory guards for GET /login/relay: how often one attempt may be polled, and which guided steps were already
 * audited. Both are bounded; entries for dead attempts age out on their own.
 */

export class PollLimiter {
  private readonly last = new Map<string, number>();

  constructor(
    private readonly minGapMs = 300,
    private readonly maxEntries = 500,
  ) {}

  /** True when this attempt may be polled now. A refused poll does not move the window. */
  take(attemptId: string, now = Date.now()): boolean {
    const previous = this.last.get(attemptId);
    if (previous !== undefined && now - previous < this.minGapMs) return false;
    this.last.delete(attemptId);
    this.last.set(attemptId, now);
    while (this.last.size > this.maxEntries) this.last.delete(this.last.keys().next().value as string);
    return true;
  }

  size(): number {
    return this.last.size;
  }
}

export class StepAuditOnce {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly ttlMs = 10 * 60_000,
    private readonly maxEntries = 1000,
  ) {}

  /** True the first time this (attempt, step) is seen within the TTL: the caller audits then. */
  firstTime(attemptId: string, stepId: number, now = Date.now()): boolean {
    const key = `${attemptId}:${stepId}`;
    const at = this.seen.get(key);
    if (at !== undefined && now - at < this.ttlMs) return false;
    this.seen.delete(key);
    this.seen.set(key, now);
    while (this.seen.size > this.maxEntries) this.seen.delete(this.seen.keys().next().value as string);
    return true;
  }

  size(): number {
    return this.seen.size;
  }
}
