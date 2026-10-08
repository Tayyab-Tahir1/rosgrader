import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { createProvider } from "./providers";
import { testAiKey } from "./suggest";

/**
 * S29c: OpenAI's current models (e.g. gpt-6-luna) refuse `max_tokens` ("Use 'max_completion_tokens' instead") and
 * some only take the default temperature; reasoning models can also return no text for a tiny budget.
 */
const KEY = "sk-test-params-0123456789abcdef";
const T0 = new Date("2026-10-05T10:00:00Z");
const ok = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: content ? "stop" : "length" }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { status: 200 });
const refused = (message: string) => new Response(JSON.stringify({ error: { message, type: "invalid_request_error" } }), { status: 400 });

/** A server that refuses the settings in `refuse` and records every body it got. */
function server(refuse: { maxTokens?: boolean; temperature?: boolean; effort?: boolean }, content = "OK", models: string[] = []) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/models")) return new Response(JSON.stringify({ data: models.map((id) => ({ id })) }), { status: 200 });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    if (refuse.maxTokens && "max_tokens" in body) return refused("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.");
    if (refuse.effort && "reasoning_effort" in body) return refused("property 'reasoning_effort' is unsupported for this model");
    if (refuse.temperature && "temperature" in body) return refused("Unsupported value: 'temperature' does not support 0.2 with this model. Only the default (1) value is supported.");
    return ok(content);
  });
  return { fetch, bodies };
}

const chat = (id: string, fetch: ReturnType<typeof server>["fetch"], model = "gpt-6-luna") =>
  createProvider({ id, apiKey: KEY, model, fetch }).chat({ system: "s", messages: [{ role: "user", content: "u" }], maxTokens: 1500 });

let db: Db;
let userId: number;
beforeEach(() => {
  testEnv();
  db = memoryDb();
  userId = insertUser(db, "grader").id;
});

describe("chat request settings", () => {
  it("asks OpenAI for max_completion_tokens, with room for reasoning", async () => {
    const s = server({ maxTokens: true });
    await chat("openai", s.fetch);
    expect(s.bodies).toHaveLength(1);
    expect(s.bodies[0]).not.toHaveProperty("max_tokens");
    expect(s.bodies[0].max_completion_tokens).toBe(6000);
  });

  it("keeps max_tokens for the other OpenAI-compatible providers", async () => {
    const s = server({});
    await chat("groq", s.fetch, "openai/gpt-oss-120b");
    expect(s.bodies[0].max_tokens).toBe(1500);
    expect(s.bodies[0]).not.toHaveProperty("max_completion_tokens");
  });

  it("S41: asks GPT-OSS on Groq for low reasoning effort (room for the JSON), and drops it if refused", async () => {
    const s = server({});
    await chat("groq", s.fetch, "openai/gpt-oss-120b");
    expect(s.bodies[0].reasoning_effort).toBe("low");
    const other = server({});
    await chat("groq", other.fetch, "llama-3.3-70b-versatile");
    expect(other.bodies[0]).not.toHaveProperty("reasoning_effort");
    const refusing = server({ effort: true });
    expect((await chat("groq", refusing.fetch, "openai/gpt-oss-20b")).text).toBe("OK");
    expect(refusing.bodies).toHaveLength(2);
    expect(refusing.bodies[1]).not.toHaveProperty("reasoning_effort");
  });

  it("S41: a request over the plan's tokens-per-minute limit says so", async () => {
    const tooBig = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: "Request too large for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Requested 9500", type: "tokens" } }), { status: 413 }),
    );
    await expect(chat("groq", tooBig, "openai/gpt-oss-120b")).rejects.toThrow(/too large for your plan's per-minute token limit/);
  });

  it("resends once with max_completion_tokens when a provider refuses max_tokens", async () => {
    const s = server({ maxTokens: true });
    const r = await chat("openrouter", s.fetch, "openai/gpt-6-luna");
    expect(r.text).toBe("OK");
    expect(s.bodies).toHaveLength(2);
    expect(s.bodies[1]).not.toHaveProperty("max_tokens");
    expect(s.bodies[1].max_completion_tokens).toBe(6000);
  });

  it("drops the temperature when the model only takes the default", async () => {
    const s = server({ temperature: true });
    const r = await chat("openai", s.fetch);
    expect(r.text).toBe("OK");
    expect(s.bodies).toHaveLength(2);
    expect(s.bodies[1]).not.toHaveProperty("temperature");
  });

  it("handles both refusals in turn, and no more resends than that", async () => {
    const both = server({ maxTokens: true, temperature: true });
    expect((await chat("openrouter", both.fetch, "x/y")).text).toBe("OK");
    expect(both.bodies).toHaveLength(3);
    const never = vi.fn(async () => refused("Unsupported parameter: 'max_tokens' or 'temperature' is wrong, use max_completion_tokens"));
    await expect(createProvider({ id: "openrouter", apiKey: KEY, model: "x/y", fetch: never }).chat({ system: "s", messages: [{ role: "user", content: "u" }] })).rejects.toThrow(/HTTP 400/);
    expect(never).toHaveBeenCalledTimes(3);
  });

  it("does not resend for an unrelated 400", async () => {
    const fetch = vi.fn(async () => refused("Invalid 'messages': empty array."));
    await expect(createProvider({ id: "openai", apiKey: KEY, model: "gpt-6-luna", fetch }).chat({ system: "s", messages: [] })).rejects.toThrow(/HTTP 400/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("key test with a reasoning model", () => {
  it("passes when the model answered but spent the tiny budget thinking", async () => {
    const s = server({ maxTokens: true }, "", ["gpt-6-luna"]);
    const r = await testAiKey(db, userId, { provider: "openai", apiKey: KEY, model: "gpt-6-luna", baseUrl: null }, { fetch: s.fetch, now: T0 });
    expect(r.model).toBe("gpt-6-luna");
  });
});
