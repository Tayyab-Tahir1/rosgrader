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
