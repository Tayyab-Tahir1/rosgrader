import { and, count, eq, gte, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import { decrypt, encrypt } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { aiKeys, aiUsage, appSettings } from "@/lib/db/schema";
import { CHATGPT_PLAN_ID, presetOf, resolveBaseUrl, isValidModelId } from "./providers";

/** A grader's saved key as the UI may see it: never the key itself, not even a fragment of it. */
export interface AiKeyView {
  provider: string;
  label: string;
  model: string | null;
  baseUrl: string | null;
  createdAt: Date;
}

export interface AiKeyInput {
  provider: string;
  apiKey: string;
  model?: string | null;
  baseUrl?: string | null;
}

function validateInput(input: AiKeyInput, env: Record<string, string | undefined>): { provider: string; apiKey: string; model: string | null; baseUrl: string | null } {
  const preset = presetOf(input.provider);
  if (!preset || input.provider === CHATGPT_PLAN_ID || preset.disabled) throw new DomainError("unknown_provider", "Choose one of the available providers.");
  const apiKey = input.apiKey.trim();
  if (apiKey.length < 8 || /\s/.test(apiKey) || apiKey.length > 500) throw new DomainError("invalid_key", "That doesn't look like an API key (no spaces, at least 8 characters).");
  let baseUrl: string | null = null;
  if (input.provider === "custom") baseUrl = resolveBaseUrl("custom", input.baseUrl ?? null, env);
  const model = input.model?.trim() || null;
  if (model && model.length > 200) throw new DomainError("invalid_model", "That model name is too long.");
  return { provider: input.provider, apiKey, model, baseUrl };
}

/** Store (or replace) the grader's key for a provider, encrypted. */
export function saveAiKey(db: Db, userId: number, input: AiKeyInput, env: Record<string, string | undefined> = process.env, now: Date = new Date()): void {
  const v = validateInput(input, env);
  db.transaction((tx) => {
    tx.delete(aiKeys).where(and(eq(aiKeys.userId, userId), eq(aiKeys.provider, v.provider))).run();
    tx.insert(aiKeys).values({ userId, provider: v.provider, encKey: encrypt(v.apiKey), label: presetOf(v.provider)!.label, baseUrl: v.baseUrl, model: v.model, createdAt: now }).run();
    // the audit log records that a key exists, never the key
    audit(tx, { actorId: userId, action: "ai.key_save", target: `user:${userId}`, meta: { provider: v.provider } }, now);
  });
}

export function deleteAiKey(db: Db, userId: number, provider: string, now: Date = new Date()): void {
  db.transaction((tx) => {
    const gone = tx.delete(aiKeys).where(and(eq(aiKeys.userId, userId), eq(aiKeys.provider, provider))).returning({ id: aiKeys.id }).all();
    if (gone.length > 0) audit(tx, { actorId: userId, action: "ai.key_delete", target: `user:${userId}`, meta: { provider } }, now);
  });
}

export function listAiKeys(db: Pick<Db, "select">, userId: number): AiKeyView[] {
  return db
    .select({ provider: aiKeys.provider, label: aiKeys.label, model: aiKeys.model, baseUrl: aiKeys.baseUrl, createdAt: aiKeys.createdAt })
    .from(aiKeys)
    .where(eq(aiKeys.userId, userId))
    .orderBy(aiKeys.id)
    .all()
    .map((k) => ({ provider: k.provider, label: k.label ?? presetOf(k.provider)?.label ?? k.provider, model: k.model, baseUrl: k.baseUrl, createdAt: k.createdAt }));
}

export function hasAiKey(db: Pick<Db, "select">, userId: number): boolean {
  return db.select({ id: aiKeys.id }).from(aiKeys).where(eq(aiKeys.userId, userId)).get() !== undefined;
}

/** Update only the chosen model of an existing key. */
export function setAiModel(db: Db, userId: number, provider: string, model: string | null): void {
  const clean = model?.trim() || null;
  if (clean && !isValidModelId(clean)) throw new DomainError("invalid_model", "That isn't a valid model name.");
  const changed = db.update(aiKeys).set({ model: clean }).where(and(eq(aiKeys.userId, userId), eq(aiKeys.provider, provider))).returning({ id: aiKeys.id }).all();
  if (changed.length === 0) throw new DomainError("no_key", "Save a key for that provider first.");
}

export interface Defaults {
  provider: string | null;
  model: string | null;
}
const DEFAULT_KEY = "ai.default";

/** The admins' course-wide default provider/model (a preference only — graders still use their own keys). */
export function getAiDefaults(db: Pick<Db, "select">): Defaults {
  const row = db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, DEFAULT_KEY)).get();
  if (!row) return { provider: null, model: null };
  try {
    const v = JSON.parse(row.value) as Partial<Defaults>;
    return { provider: typeof v.provider === "string" ? v.provider : null, model: typeof v.model === "string" ? v.model : null };
  } catch {
    return { provider: null, model: null };
  }
}

export function setAiDefaults(db: Db, actor: Actor, defaults: Defaults, now: Date = new Date()): void {
  db.transaction((tx) => {
    assertAdmin(tx, actor);
    const provider = defaults.provider || null;
    if (provider && (!presetOf(provider) || presetOf(provider)!.disabled)) throw new DomainError("unknown_provider", "Choose one of the available providers.");
    const model = defaults.model?.trim() || null;
    tx.insert(appSettings)
      .values({ key: DEFAULT_KEY, value: JSON.stringify({ provider, model }), updatedBy: actor.id, updatedAt: now })
      .onConflictDoUpdate({ target: appSettings.key, set: { value: JSON.stringify({ provider, model }), updatedBy: actor.id, updatedAt: now } })
      .run();
    audit(tx, { actorId: actor.id, action: "ai.default", meta: { provider, model } }, now);
  });
}

export interface ResolvedKey {
  provider: string;
  apiKey: string;
  model: string;
  baseUrl: string | null;
}

function pickKey(db: Pick<Db, "select">, userId: number, wanted?: string) {
  const keys = db.select().from(aiKeys).where(eq(aiKeys.userId, userId)).orderBy(aiKeys.id).all();
  if (keys.length === 0) throw new DomainError("no_ai_key", "Add your AI key first (Profile → AI assistant).");
  const defaults = getAiDefaults(db);
  const row = keys.find((k) => k.provider === wanted) ?? keys.find((k) => k.provider === defaults.provider) ?? keys[0];
  const model = row.model || (defaults.provider === row.provider ? defaults.model : null) || presetOf(row.provider)?.defaultModel || null;
  return { row, model };
}

/** Which provider/model the grader's next request would use — without touching the key. */
export function activeKeyInfo(db: Pick<Db, "select">, userId: number): { provider: string; model: string | null } | null {
  if (!hasAiKey(db, userId)) return null;
  const { row, model } = pickKey(db, userId);
  return { provider: row.provider, model };
}

/**
 * The key to use for this grader: the course default provider when they have a key for it, else their only/first
 * key. Model: their own choice, else the course default (same provider), else the preset's. Decrypted only here, for
 * the single server-side call; nothing that leaves this function toward a client contains it.
 */
export function resolveAiKey(db: Pick<Db, "select">, userId: number, wanted?: string): ResolvedKey {
  const { row, model } = pickKey(db, userId, wanted);
  if (!model) throw new DomainError("no_model", "Choose a model for this provider (Profile → AI assistant).");
  return { provider: row.provider, apiKey: decrypt(row.encKey), model, baseUrl: row.baseUrl };
}

export const DEFAULT_RATE_PER_HOUR = 30;
const HOUR_MS = 60 * 60 * 1000;

export function ratePerHour(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.ROSGRADER_AI_RATE_PER_HOUR);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_RATE_PER_HOUR;
}

/** Per-user rate limit over the last hour (suggestion requests and key tests alike). */
export function assertWithinRateLimit(db: Pick<Db, "select">, userId: number, env: Record<string, string | undefined> = process.env, now: Date = new Date()): void {
  const [row] = db
    .select({ n: count() })
    .from(aiUsage)
    .where(and(eq(aiUsage.userId, userId), gte(aiUsage.createdAt, new Date(now.getTime() - HOUR_MS))))
    .all();
  if ((row?.n ?? 0) >= ratePerHour(env)) {
    throw new DomainError("ai_rate_limited", `You've reached the limit of ${ratePerHour(env)} AI requests per hour here — try again a little later.`);
  }
}

/**
 * Take a rate-limit slot **before** the provider is called: the limit check and the usage row are one synchronous
 * database step, so parallel requests can't all pass the check and then record afterwards. The row starts as
 * not-ok with no tokens; `finishUsage` fills it in when the call returns.
 */
export function reserveUsage(
  db: Db,
  userId: number,
  entry: { provider: string; model: string | null; kind: "suggest" | "test" },
  env: Record<string, string | undefined> = process.env,
  now: Date = new Date(),
): number {
  return db.transaction(
    (tx) => {
      assertWithinRateLimit(tx, userId, env, now);
      return tx.insert(aiUsage).values({ userId, ...entry, promptTokens: 0, completionTokens: 0, ok: false, createdAt: now }).returning({ id: aiUsage.id }).get().id;
    },
    { behavior: "immediate" },
  );
}

export function finishUsage(db: Pick<Db, "update">, id: number, result: { ok: boolean; promptTokens?: number; completionTokens?: number; model?: string | null }): void {
  db.update(aiUsage)
    .set({ ok: result.ok, promptTokens: result.promptTokens ?? 0, completionTokens: result.completionTokens ?? 0, ...(result.model ? { model: result.model } : {}) })
    .where(eq(aiUsage.id, id))
    .run();
}

export interface UsageSummary {
  requests: number;
  last24h: number;
  promptTokens: number;
  completionTokens: number;
}

/** The grader's own usage counter (their provider bills or limits them, so they see what they used). */
export function usageSummary(db: Pick<Db, "select">, userId: number, now: Date = new Date()): UsageSummary {
  const [all] = db
    .select({ n: count(), p: sql<number>`coalesce(sum(${aiUsage.promptTokens}), 0)`, c: sql<number>`coalesce(sum(${aiUsage.completionTokens}), 0)` })
    .from(aiUsage)
    .where(and(eq(aiUsage.userId, userId), eq(aiUsage.kind, "suggest")))
    .all();
  const [day] = db
    .select({ n: count() })
    .from(aiUsage)
    .where(and(eq(aiUsage.userId, userId), eq(aiUsage.kind, "suggest"), gte(aiUsage.createdAt, new Date(now.getTime() - 24 * HOUR_MS))))
    .all();
  return { requests: all?.n ?? 0, last24h: day?.n ?? 0, promptTokens: Number(all?.p ?? 0), completionTokens: Number(all?.c ?? 0) };
}
