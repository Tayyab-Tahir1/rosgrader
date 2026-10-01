import { DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { AiProviderError, type ChatImage, createProvider, type FetchLike, modelSupportsVision, presetOf } from "./providers";
import { type AiFile, type AiRow, type AiScreenshot, batches, buildPrompt, parseAnswer, type Suggestion } from "./prompt";
import type { RedactionContext } from "./redact";
import { assertWithinRateLimit, recordUsage, resolveAiKey } from "./vault";

export interface SuggestInput {
  userId: number;
  taskTitle: string;
  rows: AiRow[];
  files: AiFile[];
  screenshots: AiScreenshot[];
  ctx: RedactionContext;
  /** Grader's choice in the panel; defaults to "when the model takes images". */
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
  const provider = createProvider({ id: key.provider, apiKey: key.apiKey, model: key.model, baseUrl: key.baseUrl, fetch: deps.fetch, env: deps.env });
  const vision = (input.sendScreenshots ?? modelSupportsVision(key.provider, key.model)) && input.screenshots.length > 0;
  const result: SuggestResult = { suggestions: [], narrative: null, rejected: 0, trimmed: [], provider: key.provider, model: key.model, imagesSent: 0, usage: { promptTokens: 0, completionTokens: 0, requests: 0 } };
  const groups = batches(input.rows).slice(0, 3);
  for (const [i, rows] of groups.entries()) {
    assertWithinRateLimit(db, input.userId, deps.env, now);
    const built = buildPrompt({ taskTitle: input.taskTitle, rows, files: input.files, screenshots: input.screenshots, ctx: input.ctx, vision });
    const images: ChatImage[] = i === 0 ? built.images : [];
    let reply;
    try {
      reply = await provider.chat({ system: built.system, messages: [{ role: "user", content: built.user }], images, maxTokens: 1500 });
    } catch (error) {
      recordUsage(db, input.userId, { provider: key.provider, model: key.model, kind: "suggest", promptTokens: 0, completionTokens: 0, ok: false }, now);
      throw error;
    }
    recordUsage(db, input.userId, { provider: key.provider, model: key.model, kind: "suggest", promptTokens: reply.promptTokens, completionTokens: reply.completionTokens, ok: true }, now);
    result.usage.requests += 1;
    result.usage.promptTokens += reply.promptTokens;
    result.usage.completionTokens += reply.completionTokens;
    result.imagesSent += images.length;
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

/** A tiny request to check a key (and that the model answers). Counts toward the rate limit, not the usage counter. */
export async function testAiKey(
  db: Db,
  userId: number,
  key: { provider: string; apiKey: string; model: string | null; baseUrl: string | null },
  deps: { fetch?: FetchLike; env?: Record<string, string | undefined>; now?: Date } = {},
): Promise<{ ok: true; model: string }> {
  const now = deps.now ?? new Date();
  assertWithinRateLimit(db, userId, deps.env, now);
  const model = key.model || presetOf(key.provider)?.defaultModel;
  if (!model) throw new DomainError("no_model", "Choose a model first.");
  const provider = createProvider({ id: key.provider, apiKey: key.apiKey, model, baseUrl: key.baseUrl, fetch: deps.fetch, env: deps.env });
  try {
    await provider.chat({ system: "Reply with the single word OK.", messages: [{ role: "user", content: "Say OK." }], maxTokens: 5 });
  } catch (error) {
    recordUsage(db, userId, { provider: key.provider, model, kind: "test", promptTokens: 0, completionTokens: 0, ok: false }, now);
    throw error;
  }
  recordUsage(db, userId, { provider: key.provider, model, kind: "test", promptTokens: 0, completionTokens: 0, ok: true }, now);
  return { ok: true, model };
}
