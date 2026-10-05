import { afterEach, describe, expect, it } from "vitest";
import { ClientLimiter, clientKey } from "./client-limit";

describe("ClientLimiter", () => {
  it("allows `limit` starts per client per window, then reports the wait", () => {
    const limiter = new ClientLimiter(2, 60_000);
    expect(limiter.take("a", 0)).toBe(0);
    expect(limiter.take("a", 1000)).toBe(0);
    expect(limiter.take("a", 2000)).toBe(58);
    expect(limiter.take("b", 2000)).toBe(0);
    expect(limiter.take("a", 60_001)).toBe(0);
  });

  it("S33: blocked() peeks without counting; record() counts", () => {
    const limiter = new ClientLimiter(2, 60_000);
    expect(limiter.blocked("a", 0)).toBe(0);
    expect(limiter.blocked("a", 0)).toBe(0);
    limiter.record("a", 0);
    limiter.record("a", 1000);
    expect(limiter.blocked("a", 2000)).toBe(58);
    expect(limiter.blocked("a", 60_001)).toBe(0);
  });

  it("S33: stays bounded, dropping the oldest keys, and prunes expired keys", () => {
    const limiter = new ClientLimiter(2, 60_000, 3);
    for (const key of ["a", "b", "c", "d", "e"]) limiter.take(key, 0);
    expect(limiter.size).toBe(3);
    expect(limiter.take("a", 1)).toBe(0);
    limiter.take("a", 2);
    expect(limiter.take("e", 3)).toBe(0);
    const pruning = new ClientLimiter(2, 60_000);
    for (let i = 0; i < 50; i++) pruning.take(`k${i}`, 0);
    pruning.take("late", 60_000 + 61_000);
    expect(pruning.size).toBe(1);
  });
});

describe("clientKey (trusted proxy hops)", () => {
  afterEach(() => {
    delete process.env.ROSGRADER_TRUSTED_PROXY_HOPS;
  });
  const h = (xff?: string) => new Headers(xff ? { "x-forwarded-for": xff } : {});

  it("defaults to 1 hop: the rightmost X-Forwarded-For entry (added by Tailscale Funnel), never a client-supplied one", () => {
    // A client forging "1.2.3.4" cannot change its key: the proxy appends the real address last.
    expect(clientKey(h("1.2.3.4, 100.64.0.9"))).toBe("100.64.0.9");
    expect(clientKey(h("5.6.7.8, 100.64.0.9"))).toBe("100.64.0.9");
  });

  it("uses the hop N from the right when more proxies are trusted", () => {
    process.env.ROSGRADER_TRUSTED_PROXY_HOPS = "2";
    expect(clientKey(h("1.2.3.4, 100.64.0.9, 127.0.0.1"))).toBe("100.64.0.9");
  });

  it("direct connections: Next fills X-Forwarded-For with the socket address; no header → one shared key", () => {
    expect(clientKey(h("127.0.0.1"))).toBe("127.0.0.1");
    expect(clientKey(h())).toBe("direct");
  });

  it("ignores X-Real-IP and other client-controlled headers", () => {
    expect(clientKey(new Headers({ "x-real-ip": "9.9.9.9" }))).toBe("direct");
  });
});
