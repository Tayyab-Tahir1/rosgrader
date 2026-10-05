import "server-only";
import type { Db } from "@/lib/db/db";
import { type AiFailureKind, classifyAiFailure, detectProvider, type FetchLike, presetOf, QUICK_PROVIDERS, type QuickProvider } from "@/lib/ai/providers";
import { testAiKey } from "@/lib/ai/suggest";
import { saveAiKey } from "@/lib/ai/vault";

export type QuickSetupResult =
  | { ok: true; provider: QuickProvider; label: string; model: string }
  | { ok: false; kind: AiFailureKind | "needs_provider" | "invalid"; error: string };

const isQuickProvider = (p: string): p is QuickProvider => (QUICK_PROVIDERS as readonly string[]).includes(p);

/**
 * One-step key setup: recognise the provider from the key (or take the grader's pick), test it — the usual rate-limit
 * slot, the model list and a tiny chat — and save it encrypted only when the test passed. The result never contains
 * the key, and nothing here logs it.
 */
export async function quickSetupKey(
  db: Db,
  userId: number,
  rawKey: string,
  opts: { provider?: string | null },
  deps: { fetch?: FetchLike; env?: Record<string, string | undefined>; now?: Date } = {},
): Promise<QuickSetupResult> {
  const apiKey = rawKey.trim();
  if (apiKey.length < 8 || apiKey.length > 500 || /\s/.test(apiKey)) return { ok: false, kind: "invalid", error: "That doesn't look like an API key — paste the whole key, without spaces." };
  const picked = opts.provider || null;
  if (picked !== null && !isQuickProvider(picked)) return { ok: false, kind: "invalid", error: "Choose one of the listed providers (a custom server is under More options in Profile)." };
  // a recognisable key decides; a pick only fills in for a key that can't be recognised
  const detected = detectProvider(apiKey);
  if (detected && picked !== null && picked !== detected)
    return { ok: false, kind: "invalid", error: `This looks like a ${presetOf(detected)!.label} key, but ${presetOf(picked)!.label} is selected. Set the provider back to "Which provider?" (or ${presetOf(detected)!.label}) and paste it again.` };
  const provider = detected ?? (picked !== null && isQuickProvider(picked) ? picked : null);
  if (!provider) return { ok: false, kind: "needs_provider", error: "We couldn't tell which provider this key is from. Pick it below, then paste the key again." };
  const env = deps.env ?? process.env;
  try {
    const tested = await testAiKey(db, userId, { provider, apiKey, model: null, baseUrl: null }, { ...deps, env });
    // keep the model the test proved works: a preset default can be retired, or closed to new keys (S29)
    saveAiKey(db, userId, { provider, apiKey, model: tested.model }, env, deps.now);
    return { ok: true, provider, label: presetOf(provider)!.label, model: tested.model };
  } catch (error) {
    const { kind, message } = classifyAiFailure(error);
    return { ok: false, kind, error: message };
  }
}
