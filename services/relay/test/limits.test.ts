import { describe, expect, it } from "vitest";
import { AttemptManager, type AttemptRunner, DEFAULT_LIMITS } from "../src/attempts";
import { loadConfig } from "../src/config";
import { RelayError } from "../src/errors";
import { Logger } from "../src/logger";
import { SlidingWindowLimiter } from "../src/rate-limit";

/** A runner that never finishes until aborted (no browser needed for limit tests). */
const hanging: AttemptRunner = (_creds, io) =>
  new Promise((_, reject) => io.signal.addEventListener("abort", () => reject(io.signal.reason), { once: true }));

function manager(limits = {}, runner: AttemptRunner = hanging) {
  const logs: string[] = [];
  return { logs, m: new AttemptManager(runner, new Logger((l) => logs.push(l)), { ...DEFAULT_LIMITS, ...limits }) };
}

describe("rate limits and concurrency", () => {
  it("sliding window counts hits per key and reports retry-after", () => {
    const limiter = new SlidingWindowLimiter(2, 10_000);
    limiter.record("a", 0);
    limiter.record("a", 1000);
    expect(limiter.retryAfter("a", 2000)).toBe(8);
    expect(limiter.retryAfter("b", 2000)).toBe(0);
    expect(limiter.retryAfter("a", 10_001)).toBe(0);
  });

  it("allows at most maxConcurrent running attempts", () => {
    const { m } = manager({ maxConcurrent: 2 });
    expect(m.create("a@example.test", "x").ok).toBe(true);
    expect(m.create("b@example.test", "x").ok).toBe(true);
    expect(m.create("c@example.test", "x")).toMatchObject({ ok: false, code: "busy" });
    m.close();
  });

  it("limits attempts per email (case-insensitive) and globally", () => {
    const { m } = manager({ perEmail: 2, global: 3, maxConcurrent: 10 });
    expect(m.create("a@example.test", "x").ok).toBe(true);
    expect(m.create("A@Example.test", "x").ok).toBe(true);
    expect(m.create("a@example.test", "x")).toMatchObject({ ok: false, code: "rate_limited" });
    expect(m.create("b@example.test", "x").ok).toBe(true);
    expect(m.create("c@example.test", "x")).toMatchObject({ ok: false, code: "rate_limited" });
    m.close();
  });

  it("per-email window is shorter than the global one (5 per 5 min by default)", () => {
    expect(DEFAULT_LIMITS).toMatchObject({ perEmail: 5, emailWindowMs: 5 * 60_000, windowMs: 15 * 60_000 });
    const { m } = manager({ perEmail: 1, emailWindowMs: 1000, global: 100, maxConcurrent: 10 });
    expect(m.create("a@example.test", "x", {}, 0).ok).toBe(true);
    expect(m.create("a@example.test", "x", {}, 500)).toMatchObject({ ok: false, code: "rate_limited", retryAfterSec: 1 });
    expect(m.create("a@example.test", "x", {}, 1001).ok).toBe(true);
    m.close();
  });

  it("rejects malformed input without recording a hit", () => {
    const { m } = manager({ perEmail: 1 });
    expect(m.create("not-an-email", "x")).toEqual({ ok: false, code: "invalid" });
    expect(m.create("a@example.test", "")).toEqual({ ok: false, code: "invalid" });
    expect(m.create("a@example.test", 42)).toEqual({ ok: false, code: "invalid" });
    expect(m.create("a@example.test", "x").ok).toBe(true);
    m.close();
  });

  it("maps unexpected runner failures to 'internal' without leaking their message", async () => {
    const { m, logs } = manager({}, async (creds) => {
      throw new Error(`boom ${creds.takePassword()}`);
    });
    const r = m.create("a@example.test", "leaky-secret-value");
    if (!r.ok) throw new Error("create failed");
    await new Promise((res) => setTimeout(res, 20));
    expect(m.get(r.attemptId)?.status).toEqual({ state: "error", code: "internal", message: "The sign-in relay failed unexpectedly." });
    expect(logs.join("\n")).not.toContain("leaky-secret-value");
    m.close();
  });

  it("keeps a typed RelayError from the runner", async () => {
    const { m } = manager({}, async () => {
      throw new RelayError("unsupported_mfa");
    });
    const r = m.create("a@example.test", "x");
    if (!r.ok) throw new Error("create failed");
    await new Promise((res) => setTimeout(res, 20));
    expect(m.get(r.attemptId)?.status).toMatchObject({ state: "error", code: "unsupported_mfa" });
    m.close();
  });
});

describe("config", () => {
  const base = { RELAY_SHARED_SECRET: "s".repeat(32) };

  it("defaults to system Chrome, TalTech Moodle, Microsoft IdP and loopback", () => {
    const c = loadConfig(base);
    expect(c).toMatchObject({ host: "127.0.0.1", port: 7790, channel: "chrome", headless: true, wwwroot: "https://moodle.taltech.ee" });
    // Microsoft hops through login.microsoft.com after the password (seen on the live tenant).
    expect(c.idpOrigins).toEqual(["https://login.microsoftonline.com", "https://login.microsoft.com"]);
    expect(c.limits).toMatchObject({ attemptTimeoutMs: 180_000, maxConcurrent: 2, perEmail: 5, emailWindowMs: 300_000 });
    expect(c.timing.waitMs).toBe(60_000);
    expect(c.traceProofs).toBe(false);
  });

  it("RELAY_TRACE_PROOFS=1 turns on the structure-only proof trace", () => {
    expect(loadConfig({ ...base, RELAY_TRACE_PROOFS: "1" }).traceProofs).toBe(true);
    expect(loadConfig({ ...base, RELAY_TRACE_PROOFS: "yes" }).traceProofs).toBe(false);
  });

  it("requires a long shared secret", () => {
    expect(() => loadConfig({})).toThrow(/RELAY_SHARED_SECRET/);
    expect(() => loadConfig({ RELAY_SHARED_SECRET: "short" })).toThrow(/RELAY_SHARED_SECRET/);
  });

  it("refuses to run with Playwright debug logging (it would print typed text)", () => {
    expect(() => loadConfig({ ...base, DEBUG: "pw:api" })).toThrow(/DEBUG/);
  });

  it("reads overrides", () => {
    const c = loadConfig({ ...base, RELAY_BROWSER_CHANNEL: "", RELAY_MOODLE_URL: "http://127.0.0.1:9/", RELAY_IDP_ORIGINS: "http://127.0.0.1:8/x, https://adfs.example.test", RELAY_HUMAN_DELAY_MS: "0-0" });
    expect(c.channel).toBe("");
    expect(c.wwwroot).toBe("http://127.0.0.1:9");
    expect(c.idpOrigins).toEqual(["http://127.0.0.1:8", "https://adfs.example.test"]);
    expect(c.timing.humanDelayMs).toEqual([0, 0]);
  });
});
