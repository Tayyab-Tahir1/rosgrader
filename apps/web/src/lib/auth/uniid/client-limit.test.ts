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
