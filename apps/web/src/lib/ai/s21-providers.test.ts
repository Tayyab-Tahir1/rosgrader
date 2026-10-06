import { describe, expect, it } from "vitest";
import { DomainError } from "@/lib/auth/types";
import { AiProviderError, classifyAiFailure, detectProvider, keyProviderMismatch, presetBaseUrlOverride, resolveBaseUrl } from "./providers";

describe("detectProvider", () => {
  it.each([
    ["AIzaSyFAKE0000000000000000000000000000", "gemini"],
    ["  AIzaSyFAKE0000000000000000000000000000\n", "gemini"],
    ["gsk_fake000000000000000000000000", "groq"],
    ["sk-or-v1-fake0000000000000000000000", "openrouter"],
    ["sk-proj-fake0000000000000000000000", "openai"],
    ["sk-fake0000000000000000000000", "openai"],
    ["fake-key-1234567890-abcdef", null],
    ["aizasyfake-lowercase-is-not-gemini", null],
    ["", null],
  ])("%j → %s", (key, provider) => {
    expect(detectProvider(key)).toBe(provider);
  });

  it("checks sk-or- before sk- so OpenRouter keys are never sent to OpenAI", () => {
    expect(detectProvider("sk-or-anything-at-all")).toBe("openrouter");
  });
});

describe("keyProviderMismatch", () => {
  it("refuses a recognisable key under another preset (S34: an OpenAI key was saved as Gemini)", () => {
    expect(keyProviderMismatch("gemini", "sk-proj-fake0000000000000000000000")).toBe(
      "This looks like an OpenAI key, but Google Gemini is selected. Choose OpenAI as the provider, or paste a Google Gemini key.",
    );
    expect(keyProviderMismatch("openai", "sk-or-v1-fake0000000000000000000000")).toMatch(/OpenRouter key, but OpenAI is selected/);
  });

  it("accepts a matching or unrecognisable key, and anything on a custom server", () => {
    expect(keyProviderMismatch("gemini", "AIzaSyFAKE0000000000000000000000000000")).toBeNull();
    expect(keyProviderMismatch("groq", "fake-key-1234567890-abcdef")).toBeNull();
    expect(keyProviderMismatch("custom", "sk-proj-fake0000000000000000000000")).toBeNull();
  });
});

describe("classifyAiFailure", () => {
  it("names a rejected key, a used-up quota and an unreachable provider plainly", () => {
    expect(classifyAiFailure(new AiProviderError(401, "x")).kind).toBe("wrong_key");
    expect(classifyAiFailure(new AiProviderError(403, "x")).kind).toBe("wrong_key");
    // Gemini answers a bad key with 400 "API key not valid"
    expect(classifyAiFailure(new AiProviderError(400, "The provider returned HTTP 400. API key not valid. Please pass a valid API key.")).kind).toBe("wrong_key");
    expect(classifyAiFailure(new AiProviderError(429, "x")).kind).toBe("quota");
    expect(classifyAiFailure(new AiProviderError(null, "Couldn't reach the provider: fetch failed")).kind).toBe("network");
    expect(classifyAiFailure(new DomainError("ai_rate_limited", "limit")).kind).toBe("rate_limited");
    expect(classifyAiFailure(new AiProviderError(500, "boom")).kind).toBe("other");
  });

  it("gives a message for every kind and never echoes an unknown error's text", () => {
    const other = classifyAiFailure(new Error("secret internals /var/lib"));
    expect(other.kind).toBe("other");
    expect(other.message).not.toContain("/var/lib");
    for (const e of [new AiProviderError(401, "x"), new AiProviderError(429, "x"), new AiProviderError(null, "x")]) expect(classifyAiFailure(e).message.length).toBeGreaterThan(10);
  });
});

describe("preset base-URL override (e2e only)", () => {
  const url = "http://127.0.0.1:3295/v1";
  const e2e = { NODE_ENV: "development", ROSGRADER_E2E: "1", ROSGRADER_AI_PRESET_BASE_URL_OVERRIDE: url };

  it("applies to presets only in a non-production e2e run with a loopback http URL", () => {
    expect(presetBaseUrlOverride(e2e)).toBe("http://127.0.0.1:3295/v1/");
    expect(resolveBaseUrl("gemini", null, e2e)).toBe("http://127.0.0.1:3295/v1/");
    expect(presetBaseUrlOverride({ ...e2e, ROSGRADER_AI_PRESET_BASE_URL_OVERRIDE: "http://localhost:3295/v1" })).toBe("http://localhost:3295/v1/");
  });

  it("is ignored in production, even with every other flag set", () => {
    const prod = { ...e2e, NODE_ENV: "production" };
    expect(presetBaseUrlOverride(prod)).toBeNull();
    expect(resolveBaseUrl("gemini", null, prod)).toBe("https://generativelanguage.googleapis.com/v1beta/openai/");
  });

  it("is ignored when NODE_ENV is unset or anything but development/test", () => {
    expect(presetBaseUrlOverride({ ...e2e, NODE_ENV: undefined })).toBeNull();
    expect(presetBaseUrlOverride({ ...e2e, NODE_ENV: "staging" })).toBeNull();
    for (const almost of ["Production", " development", "Development", "development ", "TEST"]) expect(presetBaseUrlOverride({ ...e2e, NODE_ENV: almost }), almost).toBeNull();
    expect(presetBaseUrlOverride({ ...e2e, NODE_ENV: "test" })).toBe("http://127.0.0.1:3295/v1/");
  });

  it("is ignored without ROSGRADER_E2E=1", () => {
    expect(presetBaseUrlOverride({ ...e2e, ROSGRADER_E2E: undefined })).toBeNull();
    expect(presetBaseUrlOverride({ ...e2e, ROSGRADER_E2E: "true" })).toBeNull();
  });

  it.each(["https://evil.example/v1", "http://10.0.0.5/v1", "http://169.254.169.254/v1", "https://127.0.0.1/v1", "http://user:pw@127.0.0.1/v1", "http://127.0.0.1.evil.example/v1", "not a url"])("ignores the non-loopback-http value %s", (bad) => {
    expect(presetBaseUrlOverride({ ...e2e, ROSGRADER_AI_PRESET_BASE_URL_OVERRIDE: bad })).toBeNull();
    expect(resolveBaseUrl("groq", null, { ...e2e, ROSGRADER_AI_PRESET_BASE_URL_OVERRIDE: bad })).toBe("https://api.groq.com/openai/v1/");
  });

  it("never touches the custom provider", () => {
    expect(() => resolveBaseUrl("custom", null, e2e)).toThrow(/base URL/);
  });
});
