/**
 * Per-client cap on starting Uni-ID attempts, in front of the relay's per-email and global limits, so one client
 * cannot use up the global budget and lock everyone else out. In memory (single web process).
 */
export class ClientLimiter {
  private readonly hits = new Map<string, number[]>();
  private lastPrune = 0;

  constructor(
    private readonly limit = 10,
    private readonly windowMs = 15 * 60 * 1000,
    /** Most keys kept; beyond it the least recently hit keys are dropped (bounded memory under a flood). */
    private readonly maxKeys = 10_000,
  ) {}

  /** Keys currently tracked (tests). */
  get size(): number {
    return this.hits.size;
  }

  private recent(key: string, now: number): number[] {
    return (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
  }

  /** Peek: 0, or the seconds to wait when `key` is over the limit. Records nothing. */
  blocked(key: string, now = Date.now()): number {
    const recent = this.recent(key, now);
    return recent.length >= this.limit ? Math.max(1, Math.ceil((recent[0] + this.windowMs - now) / 1000)) : 0;
  }

  /** Count one hit for `key`. */
  record(key: string, now = Date.now()): void {
    const recent = this.recent(key, now);
    recent.push(now);
    // re-insert so Map order is least recently hit first
    this.hits.delete(key);
    this.hits.set(key, recent);
    this.maintain(now);
  }

  /** Take back one hit recorded at `at` (a provisional hit that turned out not to count). */
  release(key: string, at: number): void {
    const times = this.hits.get(key);
    const index = times?.lastIndexOf(at) ?? -1;
    if (index >= 0) times!.splice(index, 1);
  }

  /** Records a hit and returns 0, or the seconds to wait when `key` is over the limit (nothing recorded then). */
  take(key: string, now = Date.now()): number {
    const wait = this.blocked(key, now);
    if (wait > 0) return wait;
    this.record(key, now);
    return 0;
  }

  /** Drop expired keys at most once a minute, and the oldest keys whenever there are too many. */
  private maintain(now: number): void {
    if (now - this.lastPrune >= 60_000) {
      this.lastPrune = now;
      for (const [key, times] of this.hits) {
        if (times.every((t) => t <= now - this.windowMs)) this.hits.delete(key);
      }
    }
    for (const key of this.hits.keys()) {
      if (this.hits.size <= this.maxKeys) break;
      this.hits.delete(key);
    }
  }
}

/** How many reverse proxies in front of the app append to X-Forwarded-For (Tailscale Funnel = 1). */
function trustedHops(): number {
  const hops = Number(process.env.ROSGRADER_TRUSTED_PROXY_HOPS ?? "1");
  return Number.isInteger(hops) && hops >= 1 ? hops : 1;
}

/**
 * The client address to rate-limit on: the X-Forwarded-For entry appended by the N-th trusted proxy, counted from
 * the right. Entries further left are client-supplied and ignored. On a direct connection Next itself sets the
 * header to the socket address when the client sent none. Deploy the app on 127.0.0.1 behind the proxy, so a
 * client can't reach it directly with a forged header.
 */
export function clientKey(headers: Headers): string {
  const hops = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  if (hops.length === 0) return "direct";
  return hops[Math.max(0, hops.length - trustedHops())];
}

const globalForLimiter = globalThis as unknown as { rosgraderUniIdLimiter?: ClientLimiter; rosgraderManualLimiter?: ClientLimiter };

/** Starting relay attempts: 10 per client per 15 min. */
export function startLimiter(): ClientLimiter {
  globalForLimiter.rosgraderUniIdLimiter ??= new ClientLimiter();
  return globalForLimiter.rosgraderUniIdLimiter;
}

/** Manual token sign-ins: 10 per client per 15 min. */
export function manualLimiter(): ClientLimiter {
  globalForLimiter.rosgraderManualLimiter ??= new ClientLimiter();
  return globalForLimiter.rosgraderManualLimiter;
}
