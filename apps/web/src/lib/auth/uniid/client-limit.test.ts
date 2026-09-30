import { describe, expect, it } from "vitest";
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

  it("keys on the first forwarded hop", () => {
    expect(clientKey(new Request("http://x", { headers: { "x-forwarded-for": "100.64.0.9, 127.0.0.1" } }))).toBe("100.64.0.9");
    expect(clientKey(new Request("http://x"))).toBe("local");
  });
});
