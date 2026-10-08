import { DomainError } from "@/lib/auth/types";
import { isE2eSeamEnabled } from "@/lib/env/e2e-seam";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ProviderPreset {
  id: string;
  label: string;
  /** OpenAI-compatible base URL (`/chat/completions` and `/models` hang off it); null for "custom". */
  baseUrl: string | null;
  /** Where a grader gets a (free) key. */
  keyUrl: string | null;
  keyHint: string;
  defaultModel: string | null;
  /** Rough default; the grader can still switch screenshots off or on in the panel. */
  vision: boolean;
  /** Listed but not usable yet. */
  disabled?: boolean;
  note?: string;
}

/**
 * Extension point for "Sign in with ChatGPT" (PLAN §3 "AI"): OpenAI's flow can't be used by a hosted site yet
 * (commercial-partner approval, Plus/Pro only, desktop/CLI focus). The slot exists so the UI and settings already
 * know the id; there is deliberately NO implementation — `createProvider("chatgpt-plan", …)` refuses. When OpenAI
 * opens it to us, add an `AiProvider` here whose `chat()` goes through the plan's endpoint and drop `disabled`.
 */
export const CHATGPT_PLAN_ID = "chatgpt-plan";

export const PRESETS: readonly ProviderPreset[] = [
  {
    id: "gemini",
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    keyUrl: "https://aistudio.google.com/apikey",
    keyHint: "Sign in with a Google account, choose “Create API key” and copy it. The free tier is enough for grading.",
    defaultModel: "gemini-flash-latest",
    vision: true,
  },
  {
    id: "groq",
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    keyUrl: "https://console.groq.com/keys",
    keyHint: "Create a free account, open API Keys → Create API Key.",
    defaultModel: "openai/gpt-oss-120b",
    vision: false,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    keyUrl: "https://openrouter.ai/keys",
    keyHint: "Create an account, then Keys → Create Key. Models whose name ends in “:free” cost nothing.",
    defaultModel: "meta-llama/llama-3.3-70b-instruct:free",
    vision: false,
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    keyUrl: "https://platform.openai.com/api-keys",
    keyHint: "An OpenAI API key (billing required — this is not the ChatGPT subscription).",
    defaultModel: "gpt-4o-mini",
    vision: true,
  },
  {
    id: "custom",
    label: "Custom (base URL)",
    baseUrl: null,
    keyUrl: null,
    keyHint: "Any OpenAI-compatible server — e.g. the TalTech HPC llama.cpp endpoint. Enter its base URL (ending in /v1) and its key.",
    defaultModel: null,
    vision: false,
  },
  {
    id: CHATGPT_PLAN_ID,
    label: "ChatGPT plan",
    baseUrl: null,
    keyUrl: null,
    keyHint: "",
    defaultModel: null,
    vision: false,
    disabled: true,
    note: "Coming when OpenAI opens “Sign in with ChatGPT” to us.",
  },
];

export function presetOf(id: string): ProviderPreset | undefined {
  return PRESETS.find((p) => p.id === id);
}

/** Models that take images, by name — a hint only; the panel lets the grader override it. */
export function modelSupportsVision(provider: string, model: string | null | undefined): boolean {
  const m = (model ?? "").toLowerCase();
  if (/vision|llava|pixtral|-vl|vl-|gpt-4o|gpt-4\.1|gpt-5|gemini|claude/.test(m)) return true;
  return presetOf(provider)?.vision === true && m === "";
}

/** Providers a pasted key can be recognised for (and picked from when it can't). */
export const QUICK_PROVIDERS = ["gemini", "groq", "openrouter", "openai"] as const;
export type QuickProvider = (typeof QUICK_PROVIDERS)[number];

/** Which provider issued a key, from its prefix; null when it can't be told (the grader picks). */
export function detectProvider(key: string): QuickProvider | null {
  const k = key.trim();
  if (k.startsWith("AIza")) return "gemini";
  if (k.startsWith("gsk_")) return "groq";
  // before "sk-": an OpenRouter key must never be sent to OpenAI
  if (k.startsWith("sk-or-")) return "openrouter";
  if (k.startsWith("sk-")) return "openai";
  return null;
}

/**
 * Why a key can't be used with the chosen preset (its prefix says another provider issued it), or null when it can.
 * A custom server takes any key: self-hosted gateways often issue "sk-" keys. A new preset whose keys also start with
 * "sk-" (DeepSeek, Mistral…) needs its own rule in `detectProvider` first, or its keys are refused here.
 */
export function keyProviderMismatch(provider: string, key: string, when: "selected" | "saved" = "selected"): string | null {
  if (provider === "custom") return null;
  const detected = detectProvider(key);
  if (!detected || detected === provider) return null;
  const is = presetOf(detected)!.label;
  const picked = presetOf(provider)?.label ?? provider;
  const a = (label: string) => (/^[aeiou]/i.test(label) ? `an ${label}` : `a ${label}`);
  if (when === "saved") return `Your saved ${picked} key looks like ${a(is)} key. In Profile → AI assistant, delete it and add the key again.`;
  return `This looks like ${a(is)} key, but ${picked} is selected. Choose ${is} as the provider, or paste ${a(picked)} key.`;
}

export type AiFailureKind = "wrong_key" | "quota" | "network" | "rate_limited" | "other";

/** A failed key test, in words a grader can act on. Unknown errors never show their own text. */
export function classifyAiFailure(error: unknown): { kind: AiFailureKind; message: string } {
  if (error instanceof DomainError && error.code === "ai_rate_limited") return { kind: "rate_limited", message: error.message };
  if (error instanceof AiProviderError) {
    if (error.status === 401 || error.status === 403 || (error.status === 400 && /api key/i.test(error.message)))
      return { kind: "wrong_key", message: "That key was not accepted. Copy it again from the key page — the whole key, nothing else — and paste it here." };
    if (error.status === 429) return { kind: "quota", message: "The key works, but its free quota is used up right now. Wait a minute and paste it again." };
    if (error.status === null) return { kind: "network", message: "Couldn't reach the AI provider. Check your connection and try again." };
    return { kind: "other", message: error.message };
  }
  return { kind: "other", message: "The key could not be checked right now. Try again in a moment." };
}

export class AiProviderError extends DomainError {
  constructor(
    readonly status: number | null,
    message: string,
  ) {
    super("ai_provider_error", message);
    this.name = "AiProviderError";
  }
}

export interface ChatImage {
  mime: string;
  base64: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  system: string;
  messages: ChatMessage[];
  /** Attached to the last user message (vision models). */
  images?: ChatImage[];
  maxTokens?: number;
}

export interface ChatResponse {
  text: string;
  promptTokens: number;
  completionTokens: number;
}

export interface AiProvider {
  readonly id: string;
  readonly label: string;
  readonly model: string;
  chat(request: ChatRequest): Promise<ChatResponse>;
}

/** Hostnames/IPs a grader may not aim the server at (loopback, private ranges, link-local, metadata). */
function isInternalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (h.includes(":")) return h === "::1" || h === "::" || h.startsWith("fe80") || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("::ffff:");
  return false;
}

/**
 * Validate a custom base URL. The server will call it with a grader's key, so it must not be an internal address:
 * https only, no credentials in the URL, no loopback/private/link-local host — unless the host is listed in
 * `ROSGRADER_AI_ALLOWED_HOSTS` (an admin's explicit opt-in, e.g. the HPC llama.cpp server).
 */
export function checkCustomBaseUrl(raw: string, env: Record<string, string | undefined> = process.env): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new DomainError("invalid_base_url", "That doesn't look like a URL (use https://host/v1).");
  }
  const allowed = (env.ROSGRADER_AI_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  const listed = allowed.includes(url.hostname.toLowerCase());
  if (url.username || url.password) throw new DomainError("invalid_base_url", "Don't put credentials in the URL.");
  if (!listed) {
    if (url.protocol !== "https:") throw new DomainError("invalid_base_url", "The base URL must use https.");
    if (isInternalHost(url.hostname)) throw new DomainError("invalid_base_url", "That address is internal to the server and can't be used. Ask an admin to allow the host (ROSGRADER_AI_ALLOWED_HOSTS).");
  } else if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new DomainError("invalid_base_url", "The base URL must use http or https.");
  }
  url.hash = "";
  url.search = "";
  return url.toString().replace(/\/+$/, "") + "/";
}

/**
 * Test-only: the e2e run points the built-in presets at its loopback fake (`ROSGRADER_AI_PRESET_BASE_URL_OVERRIDE`).
 * Honoured only in development/test (never production, nor with NODE_ENV unset), only with `ROSGRADER_E2E=1`, and only for a plain-http loopback URL — any other
 * value is ignored, so the presets can never be redirected in a real deployment.
 */
export function presetBaseUrlOverride(env: Record<string, string | undefined> = process.env): string | null {
  if (!isE2eSeamEnabled(env)) return null;
  const raw = env.ROSGRADER_AI_PRESET_BASE_URL_OVERRIDE;
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || url.username || url.password || !["127.0.0.1", "localhost"].includes(url.hostname)) return null;
  url.hash = "";
  url.search = "";
  return url.toString().replace(/\/+$/, "") + "/";
}

/** The base URL of a provider choice: the preset's, or the validated custom one. */
export function resolveBaseUrl(provider: string, customBaseUrl: string | null, env: Record<string, string | undefined> = process.env): string {
  if (provider === CHATGPT_PLAN_ID) throw new DomainError("provider_unavailable", "The ChatGPT plan isn't available yet.");
  const preset = presetOf(provider);
  if (!preset) throw new DomainError("unknown_provider", "Unknown AI provider.");
  if (preset.baseUrl) return presetBaseUrlOverride(env) ?? preset.baseUrl.replace(/\/+$/, "") + "/";
  if (!customBaseUrl) throw new DomainError("invalid_base_url", "Enter the server's base URL.");
  return checkCustomBaseUrl(customBaseUrl, env);
}

/** Make a provider's error text safe to show: single line, short, with the key removed. */
export function scrubError(text: string, apiKey: string): string {
  let t = text;
  if (apiKey.length >= 6) t = t.split(apiKey).join("[key]");
  return t.replace(/\s+/g, " ").trim().slice(0, 300);
}

const TIMEOUT_MS = 60_000;

/**
 * A "custom" base URL is whatever a grader typed: its error bodies and network errors can carry internal addresses
 * or file paths, so they are never shown — the user gets the status only, the details go to the server log (key removed).
 */
function customFailure(status: number, body: string, apiKey: string): AiProviderError {
  console.warn("[ai] custom provider error", { status, detail: scrubError(body, apiKey) });
  const what = status === 401 || status === 403 ? "rejected the key" : status === 404 ? "doesn't know that model or address" : status === 429 ? "is rate limiting you" : "returned an error";
  return new AiProviderError(status, `The server ${what} (HTTP ${status}). Check the base URL, the key and the model.`);
}

function httpFailure(status: number, body: string, apiKey: string, custom = false): AiProviderError {
  if (custom) return customFailure(status, body, apiKey);
  let detail = "";
  try {
    type ErrorBody = { error?: { message?: string } | string; message?: string };
    const parsed = JSON.parse(body) as ErrorBody | ErrorBody[];
    // Gemini's OpenAI-compatible endpoint wraps its error in an array
    const j = (Array.isArray(parsed) ? parsed[0] : parsed) ?? {};
    detail = typeof j.error === "string" ? j.error : (j.error?.message ?? j.message ?? "");
  } catch {
    detail = body;
  }
  detail = scrubError(detail, apiKey);
  if (status === 401 || status === 403 || (status === 400 && /api key/i.test(detail))) return new AiProviderError(status, `The provider rejected the key (HTTP ${status}). Check that it is correct and still active.${detail ? ` Provider says: ${detail}` : ""}`);
  if (status === 404) return new AiProviderError(status, `The provider doesn't know that model or address (HTTP 404).${detail ? ` Provider says: ${detail}` : ""}`);
  // Groq answers 413 when one request (prompt + answer room) is over the plan's tokens-per-minute limit
  if (status === 413 || /request too large/i.test(detail))
    return new AiProviderError(status, `This request is too large for your plan's per-minute token limit with this model (HTTP ${status}). Wait a minute and try again, or pick a model with a higher limit.${detail ? ` Provider says: ${detail}` : ""}`);
  if (status === 429) return new AiProviderError(status, `The provider's rate limit or free quota is used up (HTTP 429). Wait a bit or pick another model.${detail ? ` Provider says: ${detail}` : ""}`);
  if (BUSY_STATUSES.has(status)) return new AiProviderError(status, `The AI provider is overloaded or having trouble right now (HTTP ${status}). Wait a minute and try again.${detail ? ` Provider says: ${detail}` : ""}`);
  return new AiProviderError(status, `The provider returned HTTP ${status}.${detail ? ` ${detail}` : ""}`);
}

async function send(doFetch: FetchLike, url: string, init: RequestInit, apiKey: string, custom = false): Promise<unknown> {
  let res: Response;
  try {
    // never follow a redirect: a custom server could bounce the request (and the key) to an internal address
    res = await doFetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    const timeout = error instanceof DOMException && error.name === "TimeoutError";
    const message = error instanceof Error ? `${error.message}${error.cause instanceof Error ? ` (${error.cause.message})` : ""}` : String(error);
    if (custom) console.warn("[ai] custom provider unreachable", { detail: scrubError(message, apiKey) });
    throw new AiProviderError(null, timeout ? "The provider didn't answer in time." : custom ? "Couldn't reach the server (check the base URL; it may also be redirecting, which isn't allowed)." : `Couldn't reach the provider: ${scrubError(message, apiKey)}`);
  }
  const text = await res.text();
  if (!res.ok) throw httpFailure(res.status, text, apiKey, custom);
  try {
    return JSON.parse(text);
  } catch {
    throw new AiProviderError(res.status, "The provider's answer wasn't JSON.");
  }
}

interface ChatCompletion {
  choices?: { message?: { content?: string | { type?: string; text?: string }[] | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

type ChatBody = Record<string, unknown> & { max_tokens?: number; max_completion_tokens?: number; temperature?: number; reasoning_effort?: string };

/** Reasoning models spend part of the completion budget thinking before they answer, so give them room. */
const reasoningBudget = (maxTokens: number) => Math.max(maxTokens * 4, 256);

/**
 * The request body. OpenAI's current models refuse `max_tokens` and want `max_completion_tokens`; the other
 * OpenAI-compatible providers still take `max_tokens`.
 */
function chatBody(provider: string, model: string, messages: Record<string, unknown>[], maxTokens: number): ChatBody {
  if (provider === "openai") return { model, messages, temperature: 0.2, max_completion_tokens: reasoningBudget(maxTokens) };
  // S41: GPT-OSS on Groq thinks within the answer's room; picking options needs little of it, so the JSON fits
  if (provider === "groq" && /^openai\/gpt-oss/.test(model)) return { model, messages, temperature: 0.2, max_tokens: maxTokens, reasoning_effort: "low" };
  return { model, messages, temperature: 0.2, max_tokens: maxTokens };
}

/** At most this many corrected resends of one request (one per refused setting). */
const MAX_PARAM_RETRIES = 2;

/**
 * A provider refused one of our settings for this model (HTTP 400): the body with that setting corrected, or null when
 * the refusal is about something else. Covers models that want `max_completion_tokens` and models that only take
 * the default temperature.
 */
function adaptChatBody(body: ChatBody, error: unknown): ChatBody | null {
  if (!(error instanceof AiProviderError) || error.status !== 400) return null;
  const m = error.message;
  if (body.max_tokens !== undefined && /max_tokens/.test(m) && /max_completion_tokens/.test(m)) {
    const { max_tokens: limit, ...rest } = body;
    return { ...rest, max_completion_tokens: reasoningBudget(limit ?? 1500) };
  }
  if (body.reasoning_effort !== undefined && /reasoning_effort/.test(m)) {
    const rest = { ...body };
    delete rest.reasoning_effort;
    return rest;
  }
  if (body.temperature !== undefined && /temperature/i.test(m)) {
    const rest = { ...body };
    delete rest.temperature;
    return rest;
  }
  return null;
}

/** An OpenAI-compatible chat provider (plain `fetch`; no vendor SDK). */
export function createProvider(opts: { id: string; apiKey: string; model: string; baseUrl?: string | null; fetch?: FetchLike; env?: Record<string, string | undefined> }): AiProvider {
  const base = resolveBaseUrl(opts.id, opts.baseUrl ?? null, opts.env);
  const preset = presetOf(opts.id)!;
  const doFetch: FetchLike = opts.fetch ?? ((i, init) => fetch(i, init));
  return {
    id: opts.id,
    label: preset.label,
    model: opts.model,
    async chat(req) {
      const messages: Record<string, unknown>[] = [{ role: "system", content: req.system }];
      req.messages.forEach((m, i) => {
        const last = i === req.messages.length - 1;
        if (last && m.role === "user" && req.images && req.images.length > 0) {
          messages.push({
            role: "user",
            content: [{ type: "text", text: m.content }, ...req.images.map((img) => ({ type: "image_url", image_url: { url: `data:${img.mime};base64,${img.base64}` } }))],
          });
        } else {
          messages.push({ role: m.role, content: m.content });
        }
      });
      let body = chatBody(opts.id, opts.model, messages, req.maxTokens ?? 1500);
      let json: ChatCompletion | null = null;
      for (let attempt = 0; json === null; attempt++) {
        try {
          json = (await send(
            doFetch,
            `${base}chat/completions`,
            { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}` }, body: JSON.stringify(body) },
            opts.apiKey,
            opts.id === "custom",
          )) as ChatCompletion;
        } catch (error) {
          const adapted = attempt < MAX_PARAM_RETRIES ? adaptChatBody(body, error) : null;
          if (!adapted) throw error;
          body = adapted;
        }
      }
      const content = json.choices?.[0]?.message?.content;
      const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => c.text ?? "").join("") : "";
      if (!text.trim()) throw new AiProviderError(200, "The provider returned an empty answer.");
      return { text, promptTokens: json.usage?.prompt_tokens ?? 0, completionTokens: json.usage?.completion_tokens ?? 0 };
    },
  };
}

/** Model ids that can't hold a chat: speech, images, embeddings, moderation and realtime models. */
const NOT_CHAT = /embed|whisper|tts|audio|image|imagen|veo|guard|moderation|transcribe|dall-e|realtime|live|aqa|computer-use|robotics/i;
const PRE_RELEASE = /preview|exp|experimental/i;
const version = (id: string) => Number(/(\d+(?:\.\d+)?)/.exec(id)?.[1] ?? 0);

/** How likely a listed model is the right everyday choice for grading suggestions; higher first. */
function modelScore(provider: string, id: string): number {
  const pre = PRE_RELEASE.test(id) ? -100 : 0;
  switch (provider) {
    case "gemini":
      if (/^gemini-\d+(?:\.\d+)?-flash$/.test(id)) return 400 + version(id);
      if (id === "gemini-flash-latest") return 350;
      if (/^gemini-\d+(?:\.\d+)?-flash-lite$/.test(id)) return 300 + version(id);
      if (/^gemini-.*flash/.test(id)) return 200 + version(id) + pre;
      if (/^gemini-/.test(id)) return 100 + version(id) + pre;
      return pre;
    case "groq":
      if (id === "openai/gpt-oss-120b") return 400;
      if (id === "openai/gpt-oss-20b") return 390;
      if (/qwen/.test(id)) return 300 + pre;
      if (/llama/.test(id)) return 200 + pre;
      return 100 + pre;
    case "openrouter":
      return (id.endsWith(":free") ? 300 : 0) + (/gpt-oss|llama|qwen|gemini|deepseek/.test(id) ? 50 : 0) + pre;
    case "openai":
      if (/^gpt-\d+(?:\.\d+)?-mini$/.test(id)) return 400 + version(id);
      if (/^gpt-\d+(?:\.\d+)?o?-mini/.test(id)) return 300 + version(id) + pre;
      if (/^gpt-/.test(id)) return 200 + version(id) + pre;
      return pre;
    default:
      return 0;
  }
}

/**
 * The models to try, best first: the grader's own pick (or the preset default) while it is still on offer, then
 * the provider's listed chat models by rank — so an unavailable model falls through to a suitable one. A custom
 * server is unknown territory: only the typed model, else its first listed one, and nothing is ranked.
 * Providers retire models (S29: Groq's llama-3.3-70b-versatile, Gemini 2.5 for new keys), so a stale name must
 * never be the only option.
 */
export function candidateModels(provider: string, listed: readonly string[], preferred: string | null): string[] {
  if (provider === "custom") return preferred ? [preferred] : listed.slice(0, 1);
  const out: string[] = [];
  const add = (m: string | null | undefined) => {
    if (m && !out.includes(m)) out.push(m);
  };
  add(preferred);
  if (listed.length === 0) {
    add(presetOf(provider)?.defaultModel);
    return out;
  }
  const chat = listed.filter((id) => !NOT_CHAT.test(id));
  // a stable sort keeps the provider's own order among equals
  for (const id of [...chat].sort((x, y) => modelScore(provider, y) - modelScore(provider, x))) add(id);
  return out;
}

/** Providers whose model may be switched automatically: the presets, never a custom server (its list is unknown). */
export function canSwitchModel(provider: string): boolean {
  return provider !== "custom" && presetOf(provider) !== undefined;
}

/** True when the provider refused the *model* (unknown, retired or closed to new keys), not the key or the quota. */
export function isModelUnavailable(error: unknown): boolean {
  if (!(error instanceof AiProviderError)) return false;
  if (error.status === 404) return true;
  return error.status === 400 && /model\b.{0,160}?\b(not found|does not exist|decommission|no longer|retired|shut down|deprecated)/i.test(error.message);
}

/**
 * A 400 or 404 for a model the provider doesn't list at all: the name is wrong for this provider (S31: an OpenAI model
 * saved with a Gemini key got a plain 400), so a listed model may well answer. Without a list nothing is assumed.
 */
export function isUnlistedModelRefusal(error: unknown, model: string, listed: readonly string[]): boolean {
  return error instanceof AiProviderError && (error.status === 400 || error.status === 404) && listed.length > 0 && !listed.includes(model);
}

/** Statuses meaning "this model can't answer right now" (overloaded, upstream down): another model may well answer. */
const BUSY_STATUSES = new Set([500, 502, 503, 504, 529]);

/** True when the provider was overloaded or briefly failing for that model — not a lasting reason to change it. */
export function isModelBusy(error: unknown): boolean {
  return error instanceof AiProviderError && error.status !== null && BUSY_STATUSES.has(error.status);
}

/** The provider says outright that the model was retired or closed, as opposed to a 404 that may pass. */
const MODEL_RETIRED = /decommission|no longer available|no longer supported|retired|shut down|deprecated/i;
export function isModelRetired(error: unknown): boolean {
  return error instanceof AiProviderError && MODEL_RETIRED.test(error.message);
}

/** A model id as it may be stored and sent: what providers use, nothing a hostile list could smuggle in. */
const MODEL_ID = /^[\w.:/@+-]{1,200}$/;
export function isValidModelId(id: string): boolean {
  return MODEL_ID.test(id);
}

/** Models the provider offers (`GET {base}/models`); an empty list when it doesn't support listing. */
export async function listModels(opts: { id: string; apiKey: string; baseUrl?: string | null; fetch?: FetchLike; env?: Record<string, string | undefined> }): Promise<string[]> {
  const base = resolveBaseUrl(opts.id, opts.baseUrl ?? null, opts.env);
  const doFetch: FetchLike = opts.fetch ?? ((i, init) => fetch(i, init));
  try {
    const json = (await send(doFetch, `${base}models`, { method: "GET", headers: { authorization: `Bearer ${opts.apiKey}` } }, opts.apiKey, opts.id === "custom")) as {
      data?: { id?: string }[];
      models?: { id?: string; name?: string }[];
    };
    const raw = json.data ?? json.models ?? [];
    const ids = raw.map((m) => String((m as { id?: string }).id ?? (m as { name?: string }).name ?? "").replace(/^models\//, "")).filter(isValidModelId);
    return [...new Set(ids)].sort().slice(0, 300);
  } catch (error) {
    if (error instanceof AiProviderError && (error.status === 404 || error.status === 405 || error.status === null)) return [];
    throw error;
  }
}
