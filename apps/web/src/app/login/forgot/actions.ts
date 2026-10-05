"use server";

import type { FormState } from "@/components/auth/form-state";
import { requestPasswordReset } from "@/lib/auth/password/links";
import { getDb } from "@/lib/db/db";
import { kickMailWorker } from "@/lib/mail/worker";
import { FORBIDDEN, publicActionClient } from "../action-guard";

/** Always the same answer, whether or not the account exists (the lib also takes about as long either way). */
export async function forgotPassword(_prev: FormState, formData: FormData): Promise<FormState> {
  const client = await publicActionClient();
  if (!client) return { error: FORBIDDEN };
  const login = String(formData.get("login") ?? "").trim().slice(0, 254);
  if (!login) return { error: "Enter the email address of your account." };
  await requestPasswordReset(getDb(), { login, clientKey: client });
  kickMailWorker();
  return { saved: true };
}
