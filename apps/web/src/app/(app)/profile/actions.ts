"use server";

import { revalidatePath } from "next/cache";
import { MISMATCH } from "@/components/auth/form-state";
import type { TwoStepState } from "@/components/auth/TwoStepCard";
import { changePassword, createPassword, hasPassword } from "@/lib/auth/password/accounts";
import { actorOf, currentSessionToken, requireUser } from "@/lib/auth/server";
import { beginTwoStepSetup, confirmTwoStepSetup, disableTwoStep } from "@/lib/auth/totp/store";
import { DomainError } from "@/lib/auth/types";
import { setGraderCode, updateFullName } from "@/lib/auth/users";
import { kickMailWorker } from "@/lib/mail/worker";
import { getDb } from "@/lib/db/db";
import { AiProviderError, candidateModels, keyProviderMismatch, presetOf, resolveBaseUrl } from "@/lib/ai/providers";
import { testAiKey } from "@/lib/ai/suggest";
import { deleteAiKey, saveAiKey, setAiModel } from "@/lib/ai/vault";
import { EMAIL_KIND_INFO, EMAIL_KINDS } from "@/lib/notify/kinds";
import { setEmailPrefs } from "@/lib/notify/prefs";

export interface ProfileState {
  error?: string;
  saved?: boolean;
}

export async function saveGraderCode(_prev: ProfileState, formData: FormData): Promise<ProfileState> {
  const user = await requireUser();
  try {
    setGraderCode(getDb(), actorOf(user), String(formData.get("graderCode") ?? ""));
  } catch (error) {
    if (error instanceof DomainError) return { error: error.message };
    throw error;
  }
  revalidatePath("/profile");
  return { saved: true };
}

/** Profile → Notifications: one checkbox per email kind; admin-only kinds are left alone for graders. */
export async function saveNotificationPrefs(_prev: ProfileState, formData: FormData): Promise<ProfileState> {
  const user = await requireUser();
  const prefs = Object.fromEntries(
    EMAIL_KINDS.filter((k) => user.role === "admin" || !EMAIL_KIND_INFO[k].adminOnly).map((k) => [k, formData.get(`email.${k}`) === "on"]),
  );
  try {
    setEmailPrefs(getDb(), user.id, prefs);
  } catch (error) {
    if (error instanceof DomainError) return { error: error.message };
    throw error;
  }
  revalidatePath("/profile");
  return { saved: true };
}

// ---- Name, password and two-step (S33) ----

/** Profile → Name: the name the app shows; the layout re-renders so the shell shows it at once. */
export async function saveFullName(_prev: ProfileState, formData: FormData): Promise<ProfileState> {
  const user = await requireUser();
  try {
    updateFullName(getDb(), actorOf(user), String(formData.get("fullName") ?? ""));
  } catch (error) {
    if (error instanceof DomainError) return { error: error.message };
    throw error;
  }
  revalidatePath("/", "layout");
  return { saved: true };
}

export interface PasswordState extends ProfileState {
  /** The password was created (not changed): the page re-renders as "Change password" right after. */
  created?: boolean;
}

/** Create password (no current one needed) or Change password (current one; other sessions end). Mails a security notice. */
export async function savePassword(_prev: PasswordState, formData: FormData): Promise<PasswordState> {
  const user = await requireUser();
  const next = String(formData.get("password") ?? "");
  if (next !== String(formData.get("confirm") ?? "")) return { error: MISMATCH };
  const db = getDb();
  const created = !hasPassword(db, user.id);
  try {
    if (!created) {
      await changePassword(db, actorOf(user), { current: String(formData.get("current") ?? ""), next, keepSessionToken: await currentSessionToken() });
    } else {
      // keep this session: creating the password signs out the others
      await createPassword(db, actorOf(user), next, undefined, await currentSessionToken());
    }
  } catch (error) {
    if (error instanceof DomainError) return { error: error.message };
    throw error;
  }
  kickMailWorker();
  revalidatePath("/", "layout");
  return { saved: true, created };
}

const CODE_REFUSED = {
  wrong_code: "That code didn't work. Type the newest code from your authenticator app.",
  no_setup: "This set-up has expired. Start again with Set up.",
  rate_limited: "Too many wrong codes. Wait a few minutes, then start again.",
} as const;

/** The TwoStepCard's one action (Profile and /welcome), by `intent`: begin | confirm | disable | cancel. */
export async function twoStepAction(_prev: TwoStepState, formData: FormData): Promise<TwoStepState> {
  const user = await requireUser();
  const db = getDb();
  const password = String(formData.get("password") ?? "") || undefined;
  try {
    switch (formData.get("intent")) {
      case "begin":
        return { phase: "setup", setup: await beginTwoStepSetup(db, actorOf(user), { password }) };
      case "confirm": {
        const result = confirmTwoStepSetup(db, actorOf(user), String(formData.get("code") ?? "").replace(/\s/g, "").slice(0, 8));
        if (!result.ok) return result.reason === "no_setup" ? { phase: "idle", error: CODE_REFUSED.no_setup } : { phase: "setup", error: CODE_REFUSED[result.reason] };
        kickMailWorker();
        // not on /welcome: it re-renders without the offer (two-step is on now) before "done" can show
        if (formData.get("mode") === "manage") revalidatePath("/profile");
        return { phase: "done" };
      }
      case "disable":
        await disableTwoStep(db, actorOf(user), password ?? "");
        kickMailWorker();
        revalidatePath("/profile");
        return { phase: "off" };
      default:
        return { phase: "idle" };
    }
  } catch (error) {
    if (error instanceof DomainError) return { phase: "idle", error: error.message, askPassword: error.code === "password_required" || error.code === "wrong_password" };
    throw error;
  }
}

// ---- AI assistant (bring-your-own key) ----

export interface AiKeyTestState {
  ok?: boolean;
  error?: string;
  /** The model the test used. */
  model?: string;
  /** Models the provider lists (empty when it doesn't list any); for a preset, its chat models best first. */
  models?: string[];
  /** The provider these results belong to: the form drops them once another provider is picked. */
  provider?: string;
}

export interface AiSaveState {
  saved?: boolean;
  error?: string;
}

function aiFields(formData: FormData) {
  return {
    provider: String(formData.get("provider") ?? ""),
    apiKey: String(formData.get("apiKey") ?? ""),
    model: String(formData.get("model") ?? "").trim() || null,
    baseUrl: String(formData.get("baseUrl") ?? "").trim() || null,
  };
}

function aiRefusal(error: unknown): { error: string } {
  if (error instanceof DomainError || error instanceof AiProviderError) return { error: error.message };
  console.error("ai profile action", error instanceof Error ? error.message : "unknown");
  return { error: "That didn't work (internal error)." };
}

/** "Test key": a tiny request with the pasted key (not saved), plus the provider's model list. */
export async function testAiKeyAction(_prev: AiKeyTestState, formData: FormData): Promise<AiKeyTestState> {
  const user = await requireUser();
  try {
    const f = aiFields(formData);
    const preset = presetOf(f.provider);
    if (!preset || preset.disabled) throw new DomainError("unknown_provider", "Choose one of the available providers.");
    const apiKey = f.apiKey.trim();
    if (apiKey.length < 8 || /\s/.test(apiKey)) throw new DomainError("invalid_key", "Paste the API key first (no spaces, at least 8 characters).");
    const mismatch = keyProviderMismatch(f.provider, apiKey);
    if (mismatch) throw new DomainError("key_mismatch", mismatch);
    const baseUrl = f.provider === "custom" ? resolveBaseUrl("custom", f.baseUrl) : null;
    const result = await testAiKey(getDb(), user.id, { provider: f.provider, apiKey, model: f.model, baseUrl });
    const models = f.provider === "custom" || result.models.length === 0 ? result.models : candidateModels(f.provider, result.models, null);
    return { ok: true, model: result.model, models, provider: f.provider };
  } catch (error) {
    return aiRefusal(error);
  }
}

export async function saveAiKeyAction(_prev: AiSaveState, formData: FormData): Promise<AiSaveState> {
  const user = await requireUser();
  try {
    const f = aiFields(formData);
    const mismatch = keyProviderMismatch(f.provider, f.apiKey);
    if (mismatch) return { error: mismatch };
    saveAiKey(getDb(), user.id, f);
  } catch (error) {
    return aiRefusal(error);
  }
  revalidatePath("/profile");
  return { saved: true };
}

export async function deleteAiKeyAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  deleteAiKey(getDb(), user.id, String(formData.get("provider") ?? ""));
  revalidatePath("/profile");
}

export async function setAiModelAction(_prev: AiSaveState, formData: FormData): Promise<AiSaveState> {
  const user = await requireUser();
  try {
    setAiModel(getDb(), user.id, String(formData.get("provider") ?? ""), String(formData.get("model") ?? "") || null);
  } catch (error) {
    return aiRefusal(error);
  }
  revalidatePath("/profile");
  return { saved: true };
}
