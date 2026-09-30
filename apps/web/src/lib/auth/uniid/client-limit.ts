/**
 * Per-client cap on starting Uni-ID attempts, in front of the relay's per-email and global limits, so one client
 * cannot use up the global budget and lock everyone else out. In memory (single web process).
 */
export class ClientLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit = 10,
    private readonly windowMs = 15 * 60 * 1000,
  ) {}

  /** Records a hit and returns 0, or the seconds to wait when `key` is over the limit. */
  take(key: string, now = Date.now()): number {
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return Math.max(1, Math.ceil((recent[0] + this.windowMs - now) / 1000));
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.prune(now);
    return 0;
  }

  private prune(now: number): void {
    for (const [key, times] of this.hits) {
      if (times.every((t) => t <= now - this.windowMs)) this.hits.delete(key);
    }
  }
}

/** The client address as seen through Tailscale Funnel / a local reverse proxy (first X-Forwarded-For hop). */
export function clientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip") || "local";
}

const globalForLimiter = globalThis as unknown as { rosgraderUniIdLimiter?: ClientLimiter };
export function startLimiter(): ClientLimiter {
  globalForLimiter.rosgraderUniIdLimiter ??= new ClientLimiter();
  return globalForLimiter.rosgraderUniIdLimiter;
}
