import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { aiKeys, aiUsage } from "@/lib/db/schema";
import { decrypt } from "@/lib/crypto";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { quickSetupKey } from "./quick-setup";

const GEMINI = "AIzaSyFAKE-unit-0000000000000000000000";
const T0 = new Date("2026-10-03T10:00:00Z");
const ENV = { NODE_ENV: "test" };

function ok(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200 });
}
/** A provider that lists one model and answers the tiny chat. */
const goodFetch = () =>
  vi.fn(async (url: string) => (url.endsWith("/models") ? ok({ data: [{ id: "models/gemini-2.5-flash" }] }) : ok({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } })));
const failing = (status: number, message: string) => vi.fn(async () => new Response(JSON.stringify({ error: { message } }), { status }));

let db: Db;
let userId: number;
beforeEach(() => {
  testEnv();
  db = memoryDb();
  userId = insertUser(db, "grader").id;
});

const keysOf = () => db.select().from(aiKeys).all();

describe("quickSetupKey", () => {
  it("detects Gemini, tests the key and only then saves it, encrypted", async () => {
    const fetch = goodFetch();
    const r = await quickSetupKey(db, userId, `  ${GEMINI}\n`, {}, { fetch, env: ENV, now: T0 });
    expect(r).toEqual({ ok: true, provider: "gemini", label: "Google Gemini", model: "gemini-2.5-flash" });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][0]).toBe("https://generativelanguage.googleapis.com/v1beta/openai/models");
    const [row] = keysOf();
    expect(row.provider).toBe("gemini");
    expect(row.model).toBe("gemini-2.5-flash"); // the model the test used, not a default that may be retired
    expect(row.encKey).not.toContain(GEMINI);
    expect(decrypt(row.encKey)).toBe(GEMINI);
    // the test spent one rate-limit slot
    expect(db.select().from(aiUsage).all()).toHaveLength(1);
  });

  it.each([
    [401, "invalid api key", "wrong_key"],
    [400, "API key not valid. Please pass a valid API key.", "wrong_key"],
    [429, "quota exceeded", "quota"],
  ])("does not save when the test fails with HTTP %i", async (status, message, kind) => {
    const r = await quickSetupKey(db, userId, GEMINI, {}, { fetch: failing(status, message), env: ENV, now: T0 });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.kind).toBe(kind);
    expect(keysOf()).toHaveLength(0);
  });

  it("does not save when the provider can't be reached", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const r = await quickSetupKey(db, userId, GEMINI, {}, { fetch, env: ENV, now: T0 });
    expect(!r.ok && r.kind).toBe("network");
    expect(keysOf()).toHaveLength(0);
  });

  it("asks which provider when the key is not recognised, without calling anyone", async () => {
    const fetch = goodFetch();
    const r = await quickSetupKey(db, userId, "fake-key-1234567890-abcdef", {}, { fetch, env: ENV, now: T0 });
    expect(r).toMatchObject({ ok: false, kind: "needs_provider" });
    expect(fetch).not.toHaveBeenCalled();
    expect(keysOf()).toHaveLength(0);
  });

  it("uses the provider the grader picked for an unrecognised key", async () => {
    const fetch = goodFetch();
    const r = await quickSetupKey(db, userId, "fake-key-1234567890-abcdef", { provider: "groq" }, { fetch, env: ENV, now: T0 });
    expect(r).toMatchObject({ ok: true, provider: "groq" });
    expect(fetch.mock.calls[0][0]).toBe("https://api.groq.com/openai/v1/models");
  });

  it("refuses a recognised key that conflicts with the picked provider, without calling anyone", async () => {
    const fetch = goodFetch();
    const r = await quickSetupKey(db, userId, "sk-or-v1-fake0000000000000000000000", { provider: "openai" }, { fetch, env: ENV, now: T0 });
    expect(r).toMatchObject({ ok: false, kind: "invalid" });
    expect(!r.ok && r.error).toMatch(/OpenRouter.*OpenAI/);
    expect(fetch).not.toHaveBeenCalled();
    expect(keysOf()).toHaveLength(0);
  });

  it("a pick that matches the recognised provider is fine", async () => {
    const fetch = goodFetch();
    const r = await quickSetupKey(db, userId, GEMINI, { provider: "gemini" }, { fetch, env: ENV, now: T0 });
    expect(r).toMatchObject({ ok: true, provider: "gemini" });
  });

  it.each(["custom", "chatgpt-plan", "nope"])("refuses the picked provider %s (custom servers live under More options)", async (provider) => {
    const fetch = goodFetch();
    const r = await quickSetupKey(db, userId, "fake-key-1234567890-abcdef", { provider }, { fetch, env: ENV, now: T0 });
    expect(!r.ok && r.kind).toBe("invalid");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["short", "has a space in it 1234", "x".repeat(501)])("rejects %j before any request", async (key) => {
    const fetch = goodFetch();
    const r = await quickSetupKey(db, userId, key, { provider: "gemini" }, { fetch, env: ENV, now: T0 });
    expect(!r.ok && r.kind).toBe("invalid");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("respects the per-user rate limit and saves nothing once it is reached", async () => {
    const env = { ...ENV, ROSGRADER_AI_RATE_PER_HOUR: "1" };
    await quickSetupKey(db, userId, GEMINI, {}, { fetch: failing(401, "bad"), env, now: T0 });
    const fetch = goodFetch();
    const r = await quickSetupKey(db, userId, GEMINI, {}, { fetch, env, now: T0 });
    expect(!r.ok && r.kind).toBe("rate_limited");
    expect(fetch).not.toHaveBeenCalled();
    expect(keysOf()).toHaveLength(0);
  });

  it("never returns or logs the key, even when the provider echoes it", async () => {
    const spies = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
    const r = await quickSetupKey(db, userId, GEMINI, {}, { fetch: failing(401, `key ${GEMINI} is invalid`), env: ENV, now: T0 });
    expect(JSON.stringify(r)).not.toContain(GEMINI);
    expect(JSON.stringify(r)).not.toContain(GEMINI.slice(8));
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain(GEMINI);
  });
});
