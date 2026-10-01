"use server";

import { revalidatePath } from "next/cache";
import { actorOf, requireUser } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { setGraderCode } from "@/lib/auth/users";
import { getDb } from "@/lib/db/db";
import { AiProviderError, listModels, presetOf, resolveBaseUrl } from "@/lib/ai/providers";
import { testAiKey } from "@/lib/ai/suggest";
import { deleteAiKey, saveAiKey, setAiModel } from "@/lib/ai/vault";
import { setRemindersOptOut } from "@/lib/mail/notify";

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

export async function saveReminderPreference(_prev: ProfileState, formData: FormData): Promise<ProfileState> {
  const user = await requireUser();
  try {
    setRemindersOptOut(getDb(), user.id, formData.get("reminders") !== "on");
  } catch (error) {
    if (error instanceof DomainError) return { error: error.message };
    throw error;
  }
  revalidatePath("/profile");
  return { saved: true };
}

// ---- AI assistant (bring-your-own key) ----

export interface AiKeyTestState {
  ok?: boolean;
  error?: string;
  /** The model the test used. */
  model?: string;
  /** Models the provider lists (empty when it doesn't list any). */
  models?: string[];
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
    const baseUrl = f.provider === "custom" ? resolveBaseUrl("custom", f.baseUrl) : null;
    // listing models doubles as the first key check (a wrong key is refused here with a plain message)
    const models = await listModels({ id: f.provider, apiKey, baseUrl });
    const model = f.model || preset.defaultModel || models[0] || null;
    if (!model) throw new DomainError("no_model", "This provider doesn't list its models — type the model name, then test again.");
    const result = await testAiKey(getDb(), user.id, { provider: f.provider, apiKey, model, baseUrl });
    return { ok: true, model: result.model, models };
  } catch (error) {
    return aiRefusal(error);
  }
}

export async function saveAiKeyAction(_prev: AiSaveState, formData: FormData): Promise<AiSaveState> {
  const user = await requireUser();
  try {
    const f = aiFields(formData);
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
