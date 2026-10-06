import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { aiKeys, aiUsage } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { AiProviderError, canSwitchModel, candidateModels, isModelBusy, isModelRetired, isModelUnavailable, isUnlistedModelRefusal, listModels } from "./providers";
import { requestSuggestions, testAiKey } from "./suggest";
import { saveAiKey, setAiModel } from "./vault";

/**
 * S29: providers retire models (Groq's llama-3.3-70b-versatile in Aug 2026; Gemini 2.5 closed to new users in Sep 2026),
 * and a retired model answers 404. A key test and a suggestion must pick a model the key can use, not a stale default.
 */
const KEY = "test-fallback-0123456789abcdef";
const T0 = new Date("2026-10-05T10:00:00Z");

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const gone = (model: string) => new Response(JSON.stringify({ error: { message: `models/${model} is not found for API version v1beta, or is not supported for generateContent.` } }), { status: 404 });

const overloaded = () => new Response(JSON.stringify({ error: { code: 503, message: "The model is overloaded. Please try again later.", status: "UNAVAILABLE" } }), { status: 503 });

/** A provider that lists `listed` (null: no listing) and answers chats only for the models in `alive`; `busy` ones answer 503. */
function provider(listed: string[] | null, alive: string[], answer = "OK", busy: string[] = []) {
  const chats: string[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/models")) return listed === null ? new Response("{}", { status: 404 }) : ok({ data: listed.map((id) => ({ id: `models/${id}` })) });
    const model = String(JSON.parse(String(init?.body)).model);
    chats.push(model);
    if (busy.includes(model)) return overloaded();
    return alive.includes(model) ? ok({ choices: [{ message: { content: answer } }], usage: { prompt_tokens: 5, completion_tokens: 2 } }) : gone(model);
  });
  return { fetch, chats };
}

let db: Db;
let userId: number;
beforeEach(() => {
  testEnv();
  db = memoryDb();
  userId = insertUser(db, "grader").id;
});

describe("candidateModels", () => {
  it("ranks Gemini's newest stable Flash first and skips image, audio, embedding and preview models", () => {
    const listed = ["gemini-2.5-flash", "gemini-3.5-flash-image", "text-embedding-004", "gemini-3.8-flash-preview-09-2026", "gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-2.5-flash-preview-tts", "gemini-flash-latest"];
    const c = candidateModels("gemini", listed, null);
    expect(c[0]).toBe("gemini-3.5-flash");
    for (const bad of ["gemini-3.5-flash-image", "text-embedding-004", "gemini-2.5-flash-preview-tts"]) expect(c).not.toContain(bad);
    expect(c.indexOf("gemini-3.5-flash")).toBeLessThan(c.indexOf("gemini-2.5-flash"));
    expect(c.indexOf("gemini-flash-latest")).toBeLessThan(c.indexOf("gemini-3.5-flash-lite"));
  });

  it("ranks Groq's chat models and never offers speech or guard models", () => {
    const c = candidateModels("groq", ["whisper-large-v3", "meta-llama/llama-guard-4-12b", "qwen/qwen3.6-27b", "openai/gpt-oss-20b", "openai/gpt-oss-120b"], null);
    expect(c[0]).toBe("openai/gpt-oss-120b");
    expect(c).not.toContain("whisper-large-v3");
    expect(c).not.toContain("meta-llama/llama-guard-4-12b");
  });

  it("tries the grader's own model first, then falls through to the listed ones", () => {
    expect(candidateModels("groq", ["openai/gpt-oss-120b", "qwen/qwen3.6-27b"], "qwen/qwen3.6-27b")).toEqual(["qwen/qwen3.6-27b", "openai/gpt-oss-120b"]);
    expect(candidateModels("groq", ["openai/gpt-oss-120b"], "llama-3.3-70b-versatile")).toEqual(["llama-3.3-70b-versatile", "openai/gpt-oss-120b"]);
  });

  it("without a model list, tries the grader's model, then the preset default", () => {
    expect(candidateModels("groq", [], "my-model")).toEqual(["my-model", "openai/gpt-oss-120b"]);
    expect(candidateModels("gemini", [], null)).toEqual(["gemini-flash-latest"]);
    expect(candidateModels("custom", [], null)).toEqual([]);
  });

  it("never ranks a custom server's list: its typed model, else its first listed one", () => {
    expect(candidateModels("custom", ["paid-big", "cheap-small"], null)).toEqual(["paid-big"]);
    expect(candidateModels("custom", ["paid-big", "cheap-small"], "mine")).toEqual(["mine"]);
    expect(canSwitchModel("custom")).toBe(false);
    for (const p of ["gemini", "groq", "openai", "openrouter"]) expect(canSwitchModel(p)).toBe(true);
  });
});

describe("isModelUnavailable", () => {
  it("is true for a missing or retired model, false for key, quota and network problems", () => {
    expect(isModelUnavailable(new AiProviderError(404, "The provider doesn't know that model or address (HTTP 404)."))).toBe(true);
    expect(isModelUnavailable(new AiProviderError(400, "The provider returned HTTP 400. The model `llama-3.3-70b-versatile` has been decommissioned."))).toBe(true);
    expect(isModelUnavailable(new AiProviderError(400, "The provider returned HTTP 400. API key not valid."))).toBe(false);
    expect(isModelUnavailable(new AiProviderError(401, "rejected the key"))).toBe(false);
    expect(isModelUnavailable(new AiProviderError(429, "quota"))).toBe(false);
    expect(isModelUnavailable(new AiProviderError(null, "unreachable"))).toBe(false);
    expect(isModelUnavailable(new Error("model not found"))).toBe(false);
    // OpenAI's parameter error mentions the model but is not about it
    expect(isModelUnavailable(new AiProviderError(400, "The provider returned HTTP 400. Unsupported parameter: 'max_tokens' is not supported with this model."))).toBe(false);
    expect(isModelUnavailable(new AiProviderError(400, "The provider returned HTTP 400. Parameter 'max_tokens' is deprecated, use max_completion_tokens."))).toBe(false);
  });

  it("tells an outright retirement from a 404 that may pass", () => {
    expect(isModelRetired(new AiProviderError(404, "The provider doesn't know that model or address (HTTP 404). Provider says: This model models/gemini-2.5-flash is no longer available to new users."))).toBe(true);
    expect(isModelRetired(new AiProviderError(404, "The provider doesn't know that model or address (HTTP 404). Provider says: No endpoints found for x."))).toBe(false);
  });
});

describe("testAiKey picks a model the key can use", () => {
  it("a new Gemini key whose default is closed to new users passes with the next listed model", async () => {
    const p = provider(["gemini-2.5-flash", "gemini-3.8-flash", "gemini-3.5-flash"], ["gemini-3.5-flash"]);
    const r = await testAiKey(db, userId, { provider: "gemini", apiKey: KEY, model: null, baseUrl: null }, { fetch: p.fetch, now: T0 });
    expect(r.model).toBe("gemini-3.5-flash");
    expect(p.chats).toEqual(["gemini-3.8-flash", "gemini-3.5-flash"]);
    expect(db.select().from(aiUsage).all()).toHaveLength(1); // one rate-limit slot for the whole test
  });

  it("a Groq key passes although the old default was retired", async () => {
    const p = provider(["openai/gpt-oss-120b", "whisper-large-v3"], ["openai/gpt-oss-120b"]);
    const r = await testAiKey(db, userId, { provider: "groq", apiKey: KEY, model: null, baseUrl: null }, { fetch: p.fetch, now: T0 });
    expect(r.model).toBe("openai/gpt-oss-120b");
    expect(p.chats).toEqual(["openai/gpt-oss-120b"]);
  });

  it("tries at most three models, then reports the 404", async () => {
    const p = provider(["gemini-3.8-flash", "gemini-3.5-flash", "gemini-3.0-flash", "gemini-2.5-flash"], []);
    await expect(testAiKey(db, userId, { provider: "gemini", apiKey: KEY, model: null, baseUrl: null }, { fetch: p.fetch, now: T0 })).rejects.toThrow(/HTTP 404/);
    expect(p.chats).toHaveLength(3);
  });

  it("a model the grader typed that is no longer offered falls through to a suitable one", async () => {
    const p = provider(["openai/gpt-oss-120b"], ["openai/gpt-oss-120b"]);
    const r = await testAiKey(db, userId, { provider: "groq", apiKey: KEY, model: "llama-3.3-70b-versatile", baseUrl: null }, { fetch: p.fetch, now: T0 });
    expect(r.model).toBe("openai/gpt-oss-120b");
    expect(p.chats).toEqual(["llama-3.3-70b-versatile", "openai/gpt-oss-120b"]);
  });

  it("a custom server tests only its own model", async () => {
    const p = provider(["other-model"], ["other-model"]);
    await expect(testAiKey(db, userId, { provider: "custom", apiKey: KEY, model: "gone-model", baseUrl: "https://llm.example.test/v1" }, { fetch: p.fetch, now: T0 })).rejects.toThrow(/HTTP 404/);
    expect(p.chats).toEqual(["gone-model"]);
  });

  it("does not try other models when the key itself is refused", async () => {
    const chats: string[] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) return ok({ data: [{ id: "a" }, { id: "b" }] });
      chats.push(String(JSON.parse(String(init?.body)).model));
      return new Response("{}", { status: 401 });
    });
    await expect(testAiKey(db, userId, { provider: "groq", apiKey: KEY, model: null, baseUrl: null }, { fetch, now: T0 })).rejects.toThrow(/rejected the key/);
    expect(chats).toHaveLength(1);
  });
});

describe("suggestions heal a retired model", () => {
  const rows = [{ key: "Comments", keyNorm: "Comments", title: "Code comments", row: null, options: ["Good", "Missing"], evidence: [] }];
  const ctx = { student: { fullName: "Jaan Tamm", firstName: "Jaan", lastName: "Tamm", email: null, code: null, moodleUserId: null, username: null }, grader: { fullName: "Mari Kask", email: null, code: null, moodleUserId: null, username: null }, others: [] };
  const run = (fetch: ReturnType<typeof provider>["fetch"]) => requestSuggestions(db, { userId, taskTitle: "Task 4.1", rows, files: [], screenshots: [], ctx }, { fetch, now: T0 });
  const answer = JSON.stringify({ suggestions: [{ rowKeyNorm: "Comments", suggestedOption: "Good", confidence: 0.8, reason: "clear" }], narrative: "Fine." });
  const storedModel = () => db.select().from(aiKeys).all()[0].model;

  it("switches to a listed model, answers, and remembers the switch on the key", async () => {
    saveAiKey(db, userId, { provider: "groq", apiKey: KEY, model: "llama-3.3-70b-versatile" }, {}, T0);
    const p = provider(["openai/gpt-oss-120b", "whisper-large-v3"], ["openai/gpt-oss-120b"], answer);
    const r = await run(p.fetch);
    expect(r.model).toBe("openai/gpt-oss-120b");
    expect(r.modelSwitch).toEqual({ from: "llama-3.3-70b-versatile", to: "openai/gpt-oss-120b" });
    expect(r.suggestions).toHaveLength(1);
    expect(p.chats).toEqual(["llama-3.3-70b-versatile", "openai/gpt-oss-120b"]);
    expect(storedModel()).toBe("openai/gpt-oss-120b");
    expect(db.select({ ok: aiUsage.ok }).from(aiUsage).all().map((u) => u.ok)).toEqual([false, true]);
    // the next request goes straight to the working model
    const again = provider(["openai/gpt-oss-120b"], ["openai/gpt-oss-120b"], answer);
    await run(again.fetch);
    expect(again.chats).toEqual(["openai/gpt-oss-120b"]);
  });

  it("a key saved without a model (the old preset default) heals the same way", async () => {
    saveAiKey(db, userId, { provider: "gemini", apiKey: KEY }, {}, T0);
    const p = provider(["gemini-2.5-flash", "gemini-3.5-flash"], ["gemini-3.5-flash"], answer);
    const r = await run(p.fetch);
    expect(r.model).toBe("gemini-3.5-flash");
    expect(storedModel()).toBe("gemini-3.5-flash");
  });

  it("keeps the grader's model on a 404 while the provider still lists it (a host may be briefly down)", async () => {
    saveAiKey(db, userId, { provider: "groq", apiKey: KEY, model: "qwen/qwen3.6-27b" }, {}, T0);
    const p = provider(["qwen/qwen3.6-27b", "openai/gpt-oss-120b"], ["openai/gpt-oss-120b"], answer);
    await expect(run(p.fetch)).rejects.toThrow(/HTTP 404/);
    expect(p.chats).toEqual(["qwen/qwen3.6-27b"]);
    expect(storedModel()).toBe("qwen/qwen3.6-27b");
  });

  it("switches a still-listed model when the provider says it is no longer available", async () => {
    saveAiKey(db, userId, { provider: "gemini", apiKey: KEY, model: "gemini-2.5-flash" }, {}, T0);
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) return ok({ data: [{ id: "models/gemini-2.5-flash" }, { id: "models/gemini-3.5-flash" }] });
      const model = String(JSON.parse(String(init?.body)).model);
      if (model === "gemini-2.5-flash") return new Response(JSON.stringify({ error: { message: "This model models/gemini-2.5-flash is no longer available to new users." } }), { status: 404 });
      return ok({ choices: [{ message: { content: answer } }], usage: { prompt_tokens: 5, completion_tokens: 2 } });
    });
    const r = await run(fetch);
    expect(r.modelSwitch).toEqual({ from: "gemini-2.5-flash", to: "gemini-3.5-flash" });
    expect(storedModel()).toBe("gemini-3.5-flash");
  });

  it("never switches a custom server's model", async () => {
    saveAiKey(db, userId, { provider: "custom", apiKey: KEY, model: "gone-model", baseUrl: "https://llm.example.test/v1" }, {}, T0);
    const p = provider(["other-model"], ["other-model"], answer);
    await expect(run(p.fetch)).rejects.toThrow(/HTTP 404/);
    expect(p.chats).toEqual(["gone-model"]);
    expect(storedModel()).toBe("gone-model");
  });

  it("reports the original error when the model list can't be read either", async () => {
    saveAiKey(db, userId, { provider: "groq", apiKey: KEY, model: "llama-3.3-70b-versatile" }, {}, T0);
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) return new Response("{}", { status: 500 });
      return gone(String(JSON.parse(String(init?.body)).model));
    });
    await expect(run(fetch)).rejects.toThrow(/HTTP 404/);
    expect(storedModel()).toBe("llama-3.3-70b-versatile");
  });

  it("leaves the key alone when the error is not about the model", async () => {
    saveAiKey(db, userId, { provider: "groq", apiKey: KEY, model: "openai/gpt-oss-120b" }, {}, T0);
    const fetch = vi.fn(async (url: string) => (url.endsWith("/models") ? ok({ data: [{ id: "qwen/qwen3.6-27b" }] }) : new Response("{}", { status: 429 })));
    await expect(run(fetch)).rejects.toThrow(/HTTP 429/);
    expect(storedModel()).toBe("openai/gpt-oss-120b");
  });
});

describe("model ids from a provider", () => {
  it("drops listed ids that are not plain model names, and refuses to save one", async () => {
    const fetch = vi.fn(async () => ok({ data: [{ id: "models/gemini-3.5-flash" }, { id: "bad id with spaces" }, { id: "x".repeat(201) }, { id: "<script>" }, { id: "openai/gpt-oss-120b:free" }] }));
    expect(await listModels({ id: "gemini", apiKey: KEY, fetch })).toEqual(["gemini-3.5-flash", "openai/gpt-oss-120b:free"]);
    saveAiKey(db, userId, { provider: "groq", apiKey: KEY }, {}, T0);
    expect(() => setAiModel(db, userId, "groq", "bad id")).toThrow(/valid model name/);
    setAiModel(db, userId, "groq", "openai/gpt-oss-120b");
    expect(db.select().from(aiKeys).all()[0].model).toBe("openai/gpt-oss-120b");
  });
});

describe("an overloaded model (HTTP 503)", () => {
  it("is busy for 5xx overload statuses only", () => {
    for (const st of [500, 502, 503, 504, 529]) expect(isModelBusy(new AiProviderError(st, "x"))).toBe(true);
    for (const st of [400, 401, 404, 429]) expect(isModelBusy(new AiProviderError(st, "x"))).toBe(false);
    expect(isModelBusy(new AiProviderError(null, "x"))).toBe(false);
  });

  it("a key test steps past an overloaded model to the next suitable one", async () => {
    const p = provider(["gemini-3.8-flash", "gemini-3.5-flash"], ["gemini-3.5-flash"], "OK", ["gemini-3.8-flash"]);
    const r = await testAiKey(db, userId, { provider: "gemini", apiKey: KEY, model: null, baseUrl: null }, { fetch: p.fetch, now: T0 });
    expect(r.model).toBe("gemini-3.5-flash");
    expect(p.chats).toEqual(["gemini-3.8-flash", "gemini-3.5-flash"]);
  });

  it("says plainly to wait when every model is overloaded", async () => {
    const p = provider(["gemini-3.8-flash", "gemini-3.5-flash", "gemini-3.0-flash", "gemini-2.5-flash"], [], "OK", ["gemini-3.8-flash", "gemini-3.5-flash", "gemini-3.0-flash", "gemini-2.5-flash"]);
    await expect(testAiKey(db, userId, { provider: "gemini", apiKey: KEY, model: null, baseUrl: null }, { fetch: p.fetch, now: T0 })).rejects.toThrow(/overloaded or having trouble right now \(HTTP 503\)\. Wait a minute/);
    expect(p.chats).toHaveLength(3);
  });

  it("suggestions borrow another model for this request and keep the grader's saved model", async () => {
    const answer = JSON.stringify({ suggestions: [{ rowKeyNorm: "Comments", suggestedOption: "Good", confidence: 0.8, reason: "clear" }], narrative: "Fine." });
    saveAiKey(db, userId, { provider: "gemini", apiKey: KEY, model: "gemini-3.8-flash" }, {}, T0);
    const p = provider(["gemini-3.8-flash", "gemini-3.5-flash"], ["gemini-3.5-flash"], answer, ["gemini-3.8-flash"]);
    const rows = [{ key: "Comments", keyNorm: "Comments", title: "Code comments", row: null, options: ["Good", "Missing"], evidence: [] }];
    const ctx = { student: { fullName: "Jaan Tamm", firstName: "Jaan", lastName: "Tamm", email: null, code: null, moodleUserId: null, username: null }, grader: { fullName: "Mari Kask", email: null, code: null, moodleUserId: null, username: null }, others: [] };
    const r = await requestSuggestions(db, { userId, taskTitle: "Task 4.1", rows, files: [], screenshots: [], ctx }, { fetch: p.fetch, now: T0 });
    expect(r.suggestions).toHaveLength(1);
    expect(r.model).toBe("gemini-3.5-flash");
    expect(r.modelSwitch).toBeNull();
    expect(r.trimmed).toContain("gemini-3.8-flash was busy, so gemini-3.5-flash answered");
    expect(db.select().from(aiKeys).all()[0].model).toBe("gemini-3.8-flash");
  });

  it("a custom server's overload is reported, not worked around", async () => {
    const p = provider(["other-model"], ["other-model"], "OK", ["mine"]);
    await expect(testAiKey(db, userId, { provider: "custom", apiKey: KEY, model: "mine", baseUrl: "https://llm.example.test/v1" }, { fetch: p.fetch, now: T0 })).rejects.toThrow(/HTTP 503/);
    expect(p.chats).toEqual(["mine"]);
  });
});

/**
 * S31 (live): the profile form kept the OpenAI model list after the provider was switched to Gemini, so a Gemini key was
 * saved with "babbage-002". Gemini refused that name with a plain HTTP 400 that says nothing about "not found".
 */
describe("a model name from another provider (HTTP 400)", () => {
  const rows = [{ key: "Comments", keyNorm: "Comments", title: "Code comments", row: null, options: ["Good", "Missing"], evidence: [] }];
  const ctx = { student: { fullName: "Jaan Tamm", firstName: "Jaan", lastName: "Tamm", email: null, code: null, moodleUserId: null, username: null }, grader: { fullName: "Mari Kask", email: null, code: null, moodleUserId: null, username: null }, others: [] };
  const run = (fetch: FetchMock) => requestSuggestions(db, { userId, taskTitle: "Task 4.1", rows, files: [], screenshots: [], ctx }, { fetch, now: T0 });
  const answer = JSON.stringify({ suggestions: [{ rowKeyNorm: "Comments", suggestedOption: "Good", confidence: 0.8, reason: "clear" }], narrative: "Fine." });
  const storedModel = () => db.select().from(aiKeys).all()[0].model;
  type FetchMock = ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;

  /** Lists `listed`; answers a listed model, refuses anything else with a 400 that doesn't say "not found". */
  function gemini(listed: string[], refuseListed = false) {
    const chats: string[] = [];
    const fetch: FetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) return ok({ data: listed.map((id) => ({ id: `models/${id}` })) });
      const model = String(JSON.parse(String(init?.body)).model);
      chats.push(model);
      if (!listed.includes(model) || refuseListed) return new Response(JSON.stringify({ error: { code: 400, message: "Request contains an invalid argument.", status: "INVALID_ARGUMENT" } }), { status: 400 });
      return ok({ choices: [{ message: { content: answer } }], usage: { prompt_tokens: 5, completion_tokens: 2 } });
    });
    return { fetch, chats };
  }

  it("a saved model the provider doesn't list is replaced by a listed one, answered and saved", async () => {
    saveAiKey(db, userId, { provider: "gemini", apiKey: KEY, model: "babbage-002" }, {}, T0);
    const p = gemini(["gemini-3.5-flash", "gemini-2.5-flash"]);
    const r = await run(p.fetch);
    expect(r.modelSwitch).toEqual({ from: "babbage-002", to: "gemini-3.5-flash" });
    expect(r.suggestions).toHaveLength(1);
    expect(p.chats).toEqual(["babbage-002", "gemini-3.5-flash"]);
    expect(storedModel()).toBe("gemini-3.5-flash");
  });

  it("a 400 for a model the provider does list is about the request: reported, and the model is kept", async () => {
    saveAiKey(db, userId, { provider: "gemini", apiKey: KEY, model: "gemini-3.5-flash" }, {}, T0);
    const p = gemini(["gemini-3.5-flash", "gemini-2.5-flash"], true);
    await expect(run(p.fetch)).rejects.toThrow(/HTTP 400/);
    expect(p.chats).toEqual(["gemini-3.5-flash"]);
    expect(storedModel()).toBe("gemini-3.5-flash");
  });

  it("a key test with a typed model the provider doesn't list passes with a listed one", async () => {
    const p = gemini(["gemini-3.5-flash"]);
    const r = await testAiKey(db, userId, { provider: "gemini", apiKey: KEY, model: "babbage-002", baseUrl: null }, { fetch: p.fetch, now: T0 });
    expect(r.model).toBe("gemini-3.5-flash");
    expect(p.chats).toEqual(["babbage-002", "gemini-3.5-flash"]);
  });

  it("a key test stops at a 400 for a listed model (no guessing past a bad request)", async () => {
    const p = gemini(["gemini-3.5-flash", "gemini-2.5-flash"], true);
    await expect(testAiKey(db, userId, { provider: "gemini", apiKey: KEY, model: null, baseUrl: null }, { fetch: p.fetch, now: T0 })).rejects.toThrow(/HTTP 400/);
    expect(p.chats).toEqual(["gemini-3.5-flash"]);
  });

  it("S34: an OpenAI key saved under Gemini is named as such before anything is sent", async () => {
    saveAiKey(db, userId, { provider: "gemini", apiKey: "sk-proj-fake0123456789abcdef", model: "gpt-6-luna" }, {}, T0);
    const p = gemini(["gemini-3.5-flash"]);
    await expect(run(p.fetch)).rejects.toThrow(
      "Your saved Google Gemini key looks like an OpenAI key. In Profile → AI assistant, delete it and add the key again.",
    );
    expect(p.fetch).not.toHaveBeenCalled();
    expect(db.select().from(aiUsage).all()).toHaveLength(0);
  });

  it("S34: Gemini's bad-key 400 (its error comes as a JSON array) says the key was rejected", async () => {
    saveAiKey(db, userId, { provider: "gemini", apiKey: KEY, model: "gemini-3.5-flash" }, {}, T0);
    const body = JSON.stringify([{ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }]);
    const fetch: FetchMock = vi.fn(async () => new Response(body, { status: 400 }));
    await expect(run(fetch)).rejects.toThrow("The provider rejected the key (HTTP 400). Check that it is correct and still active. Provider says: API key not valid. Please pass a valid API key.");
    expect(storedModel()).toBe("gemini-3.5-flash");
  });

  it("isUnlistedModelRefusal needs a list, a 400/404 and a model missing from it", () => {
    const bad = new AiProviderError(400, "Request contains an invalid argument.");
    expect(isUnlistedModelRefusal(bad, "babbage-002", ["gemini-3.5-flash"])).toBe(true);
    expect(isUnlistedModelRefusal(bad, "gemini-3.5-flash", ["gemini-3.5-flash"])).toBe(false);
    expect(isUnlistedModelRefusal(bad, "babbage-002", [])).toBe(false);
    expect(isUnlistedModelRefusal(new AiProviderError(401, "bad key"), "babbage-002", ["gemini-3.5-flash"])).toBe(false);
  });
});
