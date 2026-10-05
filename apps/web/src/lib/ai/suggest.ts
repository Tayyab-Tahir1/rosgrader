import { DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { AiProviderError, candidateModels, type ChatRequest, type ChatResponse, createProvider, type FetchLike, isModelUnavailable, listModels, modelSupportsVision } from "./providers";
import { type AiFile, type AiRow, type AiScreenshot, batches, buildPrompt, parseAnswer, type Suggestion } from "./prompt";
import type { RedactionContext } from "./redact";
import { finishUsage, reserveUsage, resolveAiKey, setAiModel } from "./vault";

export interface SuggestInput {
  userId: number;
  taskTitle: string;
  rows: AiRow[];
  files: AiFile[];
  screenshots: AiScreenshot[];
  ctx: RedactionContext;
  /** Grader's choice in the panel; off unless asked for (a screenshot can show names that can't be removed). */
  sendScreenshots?: boolean;
  provider?: string;
}

export interface SuggestResult {
  suggestions: Suggestion[];
  narrative: string | null;
  rejected: number;
  trimmed: string[];
  provider: string;
  model: string;
  imagesSent: number;
  usage: { promptTokens: number; completionTokens: number; requests: number };
}

/**
 * One "AI suggestions" click: rows in batches → redacted, size-capped prompt → the grader's own provider → JSON
 * validated against each row's options. Nothing is stored except the usage counter; nothing is applied.
 */
export async function requestSuggestions(
  db: Db,
  input: SuggestInput,
  deps: { fetch?: FetchLike; env?: Record<string, string | undefined>; now?: Date } = {},
): Promise<SuggestResult> {
  const now = deps.now ?? new Date();
  if (input.rows.length === 0) throw new DomainError("no_rows", "Nothing needs you right now — every row has an answer.");
  const key = resolveAiKey(db, input.userId, input.provider);
  let model = key.model;
  const vision = (input.sendScreenshots ?? false) && modelSupportsVision(key.provider, key.model) && input.screenshots.length > 0;
  const result: SuggestResult = { suggestions: [], narrative: null, rejected: 0, trimmed: [], provider: key.provider, model, imagesSent: 0, usage: { promptTokens: 0, completionTokens: 0, requests: 0 } };
  /** One provider call with its own rate-limit slot; images go only to a model that takes them. */
  const ask = async (m: string, req: ChatRequest): Promise<ChatResponse & { imagesSent: number }> => {
    const slot = reserveUsage(db, input.userId, { provider: key.provider, model: m, kind: "suggest" }, deps.env, now);
    const images = modelSupportsVision(key.provider, m) ? (req.images ?? []) : [];
    try {
      const reply = await createProvider({ id: key.provider, apiKey: key.apiKey, model: m, baseUrl: key.baseUrl, fetch: deps.fetch, env: deps.env }).chat({ ...req, images });
      finishUsage(db, slot, { ok: true, promptTokens: reply.promptTokens, completionTokens: reply.completionTokens });
      return { ...reply, imagesSent: images.length };
    } catch (error) {
      finishUsage(db, slot, { ok: false });
      throw error;
    }
  };
  const groups = batches(input.rows).slice(0, 3);
  for (const [i, rows] of groups.entries()) {
    const built = buildPrompt({ taskTitle: input.taskTitle, rows, files: input.files, screenshots: input.screenshots, ctx: input.ctx, vision });
    const req: ChatRequest = { system: built.system, messages: [{ role: "user", content: built.user }], images: i === 0 ? built.images : [], maxTokens: 1500 };
    let reply;
    try {
      reply = await ask(model, req);
    } catch (error) {
      // S29: the model was retired (or closed to this key) — move to one the provider lists, and remember it
      if (i > 0 || !isModelUnavailable(error)) throw error;
      const listed = await listModels({ id: key.provider, apiKey: key.apiKey, baseUrl: key.baseUrl, fetch: deps.fetch, env: deps.env });
      const others = candidateModels(key.provider, listed, null).filter((m) => m !== model);
      if (others.length === 0) throw error;
      const found = await withModelFallback(others, (m) => ask(m, req));
      model = found.model;
      reply = found.value;
      setAiModel(db, input.userId, key.provider, model);
      result.model = model;
    }
    result.usage.requests += 1;
    result.usage.promptTokens += reply.promptTokens;
    result.usage.completionTokens += reply.completionTokens;
    result.imagesSent += reply.imagesSent;
    for (const t of built.trimmed) if (!result.trimmed.includes(t)) result.trimmed.push(t);
    try {
      const parsed = parseAnswer(reply.text, rows);
      result.suggestions.push(...parsed.suggestions);
      result.rejected += parsed.rejected;
      if (!result.narrative && parsed.narrative) result.narrative = parsed.narrative;
    } catch (error) {
      throw new AiProviderError(200, `${error instanceof Error ? error.message : "Unreadable answer"} Try again, or pick a different model.`);
    }
  }
  return result;
}

/** Models tried per request before giving up: enough to step past a retired default, few enough to stay cheap. */
const MAX_MODEL_TRIES = 3;

/** Run `ask` with each model in turn while the provider says that model is unavailable; any other error stops at once. */
async function withModelFallback<T>(models: readonly string[], ask: (model: string) => Promise<T>): Promise<{ model: string; value: T }> {
  let last: unknown = null;
  for (const model of models.slice(0, MAX_MODEL_TRIES)) {
    try {
      return { model, value: await ask(model) };
    } catch (error) {
      if (!isModelUnavailable(error)) throw error;
      last = error;
    }
  }
  throw last;
}

/**
 * "Test key": spends a rate-limit slot first, then lists the provider's models (which also checks the key) and sends a
 * tiny request, stepping past models the provider no longer serves. Counts toward the rate limit, not the suggestion
 * counter.
 */
export async function testAiKey(
  db: Db,
  userId: number,
  key: { provider: string; apiKey: string; model: string | null; baseUrl: string | null },
  deps: { fetch?: FetchLike; env?: Record<string, string | undefined>; now?: Date } = {},
): Promise<{ ok: true; model: string; models: string[] }> {
  const now = deps.now ?? new Date();
  const slot = reserveUsage(db, userId, { provider: key.provider, model: key.model, kind: "test" }, deps.env, now);
  try {
    const models = await listModels({ id: key.provider, apiKey: key.apiKey, baseUrl: key.baseUrl, fetch: deps.fetch, env: deps.env });
    const candidates = candidateModels(key.provider, models, key.model || null);
    if (candidates.length === 0) throw new DomainError("no_model", "This provider doesn't list its models — type the model name, then test again.");
    const { model } = await withModelFallback(candidates, (m) =>
      createProvider({ id: key.provider, apiKey: key.apiKey, model: m, baseUrl: key.baseUrl, fetch: deps.fetch, env: deps.env }).chat({ system: "Reply with the single word OK.", messages: [{ role: "user", content: "Say OK." }], maxTokens: 5 }),
    );
    finishUsage(db, slot, { ok: true, model });
    return { ok: true, model, models };
  } catch (error) {
    finishUsage(db, slot, { ok: false });
    throw error;
  }
}
