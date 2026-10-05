"use server";

import { redirect } from "next/navigation";
import { MISMATCH, type NamedFormState } from "@/components/auth/form-state";
import { acceptInvite, type AcceptResult } from "@/lib/auth/invites-accept";
import { getCurrentUser } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { kickMailWorker } from "@/lib/mail/worker";
import { FORBIDDEN, publicActionClient, signInFresh, waitText } from "../../login/action-guard";
import { REFUSED } from "./messages";

/** The invite accept form: creates the account with its password, signs the person in, then the two-step offer. */
export async function acceptInviteAction(_prev: NamedFormState, formData: FormData): Promise<NamedFormState> {
  const fullName = String(formData.get("fullName") ?? "").slice(0, 200);
  const refuse = (error: string): NamedFormState => ({ error, fullName });
  const client = await publicActionClient();
  if (!client) return refuse(FORBIDDEN);
  if (await getCurrentUser()) return refuse("You're signed in. Sign out first to accept this invitation.");
  const token = String(formData.get("token") ?? "");
  if (!/^[\w-]{20,100}$/.test(token)) return refuse(REFUSED.unknown);
  const password = String(formData.get("password") ?? "");
  if (password !== String(formData.get("confirm") ?? "")) return refuse(MISMATCH);
  let result: AcceptResult;
  try {
    result = await acceptInvite(getDb(), token, { fullName, password, clientKey: client });
  } catch (error) {
    if (error instanceof DomainError) return refuse(error.message);
    throw error;
  }
  if (!result.ok) return refuse(result.reason === "rate_limited" ? waitText(result.retryAfterSec) : REFUSED[result.reason]);
  // the security notice (and, for invites, the admin's note) is queued: send it now
  kickMailWorker();
  await signInFresh(result.userId);
  redirect("/welcome");
}
