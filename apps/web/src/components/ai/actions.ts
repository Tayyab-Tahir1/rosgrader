"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { quickSetupKey } from "./quick-setup";

export interface QuickKeyState {
  ok?: boolean;
  label?: string;
  model?: string;
  error?: string;
  /** The provider couldn't be told from the key: the form shows a provider choice. */
  needsProvider?: boolean;
  /** Bumped on every answer, so the form can react to a repeated one. */
  seq?: number;
}

/** Paste → recognise → test → save (only when the test passed). The signed-in grader's own key only; the key never comes back. */
export async function quickSetupAiKeyAction(prev: QuickKeyState, formData: FormData): Promise<QuickKeyState> {
  const user = await requireUser();
  const seq = (prev.seq ?? 0) + 1;
  const apiKey = formData.get("apiKey");
  const provider = formData.get("provider");
  try {
    const r = await quickSetupKey(getDb(), user.id, typeof apiKey === "string" ? apiKey : "", { provider: typeof provider === "string" && provider ? provider : null });
    if (!r.ok) return { error: r.error, needsProvider: r.kind === "needs_provider" || (prev.needsProvider === true && r.kind === "invalid"), seq };
    revalidatePath("/profile");
    return { ok: true, label: r.label, model: r.model, seq };
  } catch (error) {
    // unexpected (e.g. the database): the message only, never the form data
    console.error("ai quick setup", error instanceof Error ? error.message : "unknown");
    return { error: "That didn't work (internal error). Try again in a moment.", seq };
  }
}
