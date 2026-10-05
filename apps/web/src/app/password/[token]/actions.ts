"use server";

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { MISMATCH, type NamedFormState } from "@/components/auth/form-state";
// aliased: a "use…" name would read as a React hook to the linter
import { usePasswordLink as redeemPasswordLink } from "@/lib/auth/password/links";
import { homeFor } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { updateFullName } from "@/lib/auth/users";
import { getDb } from "@/lib/db/db";
import { kickMailWorker } from "@/lib/mail/worker";
import { users } from "@/lib/db/schema";
import { FORBIDDEN, publicActionClient, signInFresh, waitText } from "../../login/action-guard";

const UNUSABLE = "This link can't be used any more. Ask for a new one with Forgot password.";

/** /password/<token>: set the password (single use, signs out everywhere), then sign in or send to /login. */
export async function savePasswordFromLink(_prev: NamedFormState, formData: FormData): Promise<NamedFormState> {
  const name = formData.has("fullName") ? String(formData.get("fullName") ?? "").trim().slice(0, 200) : null;
  const refuse = (error: string): NamedFormState => ({ error, ...(name !== null ? { fullName: name } : {}) });
  const client = await publicActionClient();
  if (!client) return refuse(FORBIDDEN);
  const token = String(formData.get("token") ?? "");
  if (!/^[\w-]{20,100}$/.test(token)) return refuse(UNUSABLE);
  const password = String(formData.get("password") ?? "");
  if (password !== String(formData.get("confirm") ?? "")) return refuse(MISMATCH);
  if (name !== null && (name.length < 2 || name.length > 100)) return refuse("Your name needs 2 to 100 characters.");
  const db = getDb();
  let result;
  try {
    result = await redeemPasswordLink(db, token, password, undefined, client);
  } catch (error) {
    if (error instanceof DomainError) return refuse(error.message);
    throw error;
  }
  if (!result.ok) return refuse(result.reason === "rate_limited" ? waitText(result.retryAfterSec) : UNUSABLE);
  // the security notice (and, for invites, the admin's note) is queued: send it now
  kickMailWorker();
  // a link is one factor: with two-step on, the code is still needed, whatever the link's purpose (nothing else changes here)
  if (result.twoStep) redirect("/login?reset=1");
  const user = db.select({ role: users.role, fullName: users.fullName }).from(users).where(eq(users.id, result.userId)).get();
  if (!user) return refuse(UNUSABLE);
  if (name !== null && name !== user.fullName) {
    try {
      updateFullName(db, { id: result.userId, role: user.role }, name);
    } catch (error) {
      // the password is set either way; the name can be changed in Profile
      if (!(error instanceof DomainError)) throw error;
    }
  }
  await signInFresh(result.userId);
  redirect(result.purpose === "setup" ? "/welcome" : homeFor(user));
}
