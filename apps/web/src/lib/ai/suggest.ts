import { DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { AiProviderError, canSwitchModel, candidateModels, type ChatResponse, createProvider, type FetchLike, isModelBusy, isModelRetired, isModelUnavailable, isUnlistedModelRefusal, keyProviderMismatch, listModels, modelSupportsVision } from "./providers";
import { type AiFile, type AiRow, type AiScreenshot, batches, buildPrompt, LIMITS, parseAnswer, promptBudget, type Suggestion } from "./prompt";
import type { RedactionContext } from "./redact";
import { finishUsage, reserveUsage, resolveAiKey, setAiModel } from "./vault";

export interface SuggestInput {
  userId: number;
  taskTitle: string;
  rows: AiRow[];
  files: AiFile[];
  screenshots: AiScreenshot[];
  ctx: RedactionContext;
  /** S41: the grading form's instructions and the teacher's reference solution for the task. */
  instructions?: string[];
  reference?: AiFile[];
  /** "Run again with screenshots" only; an automatic run never sends them (a screenshot can show names that can't be removed). */
  sendScreenshots?: boolean;
  provider?: string;
}

export interface SuggestResult {
  suggestions: Suggestion[];
  rejected: number;
  trimmed: string[];
  provider: string;
  model: string;
  /** Set when the saved model was no longer offered and another one answered (and is now saved). */
  modelSwitch: { from: string; to: string } | null;
  imagesSent: number;
  usage: { promptTokens: number; completionTokens: number; requests: number };
}

/**
 * One AI run: rows in batches → redacted, size-capped prompt → the grader's own provider → JSON validated against
 * each row's options. Only the usage counter is written here; the caller stores the run (lib/ai/runs).
 */
export async function requestSuggestions(
  db: Db,
  input: SuggestInput,
  deps: { fetch?: FetchLike; env?: Record<string, string | undefined>; now?: Date } = {},
): Promise<SuggestResult> {
  const now = deps.now ?? new Date();
  if (input.rows.length === 0) throw new DomainError("no_rows", "This sheet has no rows with options for the AI to answer.");
  const key = resolveAiKey(db, input.userId, input.provider);
  // S34: a key saved under the wrong provider only ever earns a bare HTTP 400 — say what is wrong instead
  const mismatch = keyProviderMismatch(key.provider, key.apiKey, "saved");
  if (mismatch) throw new DomainError("key_mismatch", mismatch);
  let model = key.model;
  const wantImages = (input.sendScreenshots ?? false) && input.screenshots.length > 0;
  const budget = promptBudget(key.provider);
  const result: SuggestResult = { suggestions: [], rejected: 0, trimmed: [], provider: key.provider, model, modelSwitch: null, imagesSent: 0, usage: { promptTokens: 0, completionTokens: 0, requests: 0 } };
  /** One provider call with its own rate-limit slot; the prompt is built for that model (images only if it takes them). */
  const ask = async (m: string, rows: SuggestInput["rows"], first: boolean): Promise<{ reply: ChatResponse; trimmed: string[]; imagesSent: number }> => {
    const built = buildPrompt({ taskTitle: input.taskTitle, rows, files: input.files, screenshots: input.screenshots, ctx: input.ctx, vision: wantImages && modelSupportsVision(key.provider, m), instructions: input.instructions, reference: input.reference, budget });
    const images = first ? built.images : [];
    const slot = reserveUsage(db, input.userId, { provider: key.provider, model: m, kind: "suggest" }, deps.env, now);
    try {
      const reply = await createProvider({ id: key.provider, apiKey: key.apiKey, model: m, baseUrl: key.baseUrl, fetch: deps.fetch, env: deps.env }).chat({ system: built.system, messages: [{ role: "user", content: built.user }], images, maxTokens: budget.answerTokens });
      finishUsage(db, slot, { ok: true, promptTokens: reply.promptTokens, completionTokens: reply.completionTokens });
      return { reply, trimmed: built.trimmed, imagesSent: images.length };
    } catch (error) {
      finishUsage(db, slot, { ok: false });
      throw error;
    }
  };
  /**
   * S29: the saved model is no longer offered — pick a suitable listed one, answer with it, and save it. Only when the
   * provider says so: the model is missing from its list, or the error says it was retired. A 404 for a model that is
   * still listed may pass (a host briefly down), so the grader's choice stays. S31: a plain 400 counts too when the
   * model is not listed (a name from another provider); a 400 for a listed model is about the request, not the model.
   */
  const switchModel = async (error: unknown, rows: SuggestInput["rows"]) => {
    const refused = error instanceof AiProviderError && (error.status === 400 || error.status === 404);
    if (!canSwitchModel(key.provider) || !refused) throw error;
    let listed: string[];
    try {
      listed = await listModels({ id: key.provider, apiKey: key.apiKey, baseUrl: key.baseUrl, fetch: deps.fetch, env: deps.env });
    } catch {
      throw error;
    }
    if (listed.length === 0 || (listed.includes(model) && !isModelRetired(error))) throw error;
    const others = candidateModels(key.provider, listed, null).filter((m) => m !== model);
    if (others.length === 0) throw error;
    const found = await withModelFallback(others.slice(0, MAX_MODEL_TRIES - 1), (m) => ask(m, rows, true));
    result.modelSwitch = { from: model, to: found.model };
    model = found.model;
    result.model = model;
    setAiModel(db, input.userId, key.provider, model);
    return found.value;
  };
  /** The model is overloaded right now: let another listed one answer this time, and keep the grader's choice. */
  const busyFallback = async (error: unknown, rows: SuggestInput["rows"], first: boolean) => {
    if (!canSwitchModel(key.provider)) throw error;
    let listed: string[];
    try {
      listed = await listModels({ id: key.provider, apiKey: key.apiKey, baseUrl: key.baseUrl, fetch: deps.fetch, env: deps.env });
    } catch {
      throw error;
    }
    const others = candidateModels(key.provider, listed, null).filter((m) => m !== model);
    if (others.length === 0) throw error;
    const found = await withModelFallback(others.slice(0, MAX_MODEL_TRIES - 1), (m) => ask(m, rows, first));
    const note = `${model} was busy, so ${found.model} answered`;
    if (!result.trimmed.includes(note)) result.trimmed.push(note);
    result.model = found.model;
    return found.value;
  };
  const groups = batches(input.rows).slice(0, LIMITS.maxRequests);
  for (const [i, rows] of groups.entries()) {
    let out;
    try {
      out = await ask(model, rows, i === 0);
    } catch (error) {
      if (isModelBusy(error)) out = await busyFallback(error, rows, i === 0);
      else if (i > 0) throw error;
      else out = await switchModel(error, rows);
    }
    const reply = out.reply;
    result.usage.requests += 1;
    result.usage.promptTokens += reply.promptTokens;
    result.usage.completionTokens += reply.completionTokens;
    result.imagesSent += out.imagesSent;
    for (const t of out.trimmed) if (!result.trimmed.includes(t)) result.trimmed.push(t);
    try {
      const parsed = parseAnswer(reply.text, rows);
      result.suggestions.push(...parsed.suggestions);
      result.rejected += parsed.rejected;
    } catch (error) {
      throw new AiProviderError(200, `${error instanceof Error ? error.message : "Unreadable answer"} Try again, or pick a different model.`);
    }
  }
  return result;
}

/** Models tried per request before giving up: enough to step past a retired default, few enough to stay cheap. */
const MAX_MODEL_TRIES = 3;

/**
 * Run `ask` with each model in turn while the provider says that model is unavailable or overloaded, or refuses a model
 * it doesn't list (`listed`); any other error stops at once.
 */
async function withModelFallback<T>(models: readonly string[], ask: (model: string) => Promise<T>, listed: readonly string[] = []): Promise<{ model: string; value: T }> {
  let last: unknown = null;
  for (const model of models.slice(0, MAX_MODEL_TRIES)) {
    try {
      return { model, value: await ask(model) };
    } catch (error) {
      if (!isModelUnavailable(error) && !isModelBusy(error) && !isUnlistedModelRefusal(error, model, listed)) throw error;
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
    // a preset steps past models it no longer offers to a suitable listed one; a custom server tests only its own pick
    const { model } = await withModelFallback(canSwitchModel(key.provider) ? candidates : candidates.slice(0, 1), (m) =>
      createProvider({ id: key.provider, apiKey: key.apiKey, model: m, baseUrl: key.baseUrl, fetch: deps.fetch, env: deps.env })
        .chat({ system: "Reply with the single word OK.", messages: [{ role: "user", content: "Say OK." }], maxTokens: 5 })
        .catch((error: unknown) => {
          // a reasoning model can spend the tiny budget thinking and return no text: it still answered, so the key works
          if (error instanceof AiProviderError && error.status === 200 && /empty answer/.test(error.message)) return null;
          throw error;
        }),
      models,
    );
    finishUsage(db, slot, { ok: true, model });
    return { ok: true, model, models };
  } catch (error) {
    finishUsage(db, slot, { ok: false });
    throw error;
  }
}
