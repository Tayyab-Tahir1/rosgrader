"use server";

import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { LoginStepState } from "@/components/auth/PasswordLogin";
import { DevIdentityProvider, devLoginEnabled } from "@/lib/auth/dev-provider";
import { admitIdentity } from "@/lib/auth/gate";
import { signInWithPassword } from "@/lib/auth/password/accounts";
import { openStep, sealStep, stepCookieDeletion, stepCookieName, stepCookieOptions } from "@/lib/auth/password/step-cookie";
import { safeNext } from "@/lib/auth/redirect";
import { completeTwoStepSignIn } from "@/lib/auth/totp/store";
import type { VerifiedIdentity } from "@/lib/auth/types";
import { homeFor, startSession } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { users } from "@/lib/db/schema";
import { FORBIDDEN, publicActionClient, signInFresh, waitText } from "./action-guard";
import { kickMailWorker } from "@/lib/mail/worker";

export interface DevLoginState {
  error?: string;
}

/** Dev stub sign-in: trusts the chosen synthetic email, then applies the real login gate. */
export async function devLogin(_prev: DevLoginState, formData: FormData): Promise<DevLoginState> {
  if (!devLoginEnabled()) {
    return { error: "Development sign-in is disabled on this server." };
  }
  let identity: VerifiedIdentity;
  try {
    identity = await new DevIdentityProvider().authenticate({ email: String(formData.get("email") ?? "") });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Sign-in failed" };
  }
  const invite = String(formData.get("invite") ?? "") || null;
  const db = getDb();
  const result = admitIdentity(db, identity, invite);
  if (!result.ok) {
    redirect(`/not-invited?reason=${result.reason}`);
  }
  await startSession(result.userId, "dev");
  const user = db.select({ role: users.role }).from(users).where(eq(users.id, result.userId)).get();
  redirect(safeNext(formData.get("next")) ?? homeFor(user ?? { role: "grader" }));
}

const WRONG_PASSWORD = "Email or password is wrong.";

/** A full sign-in: the session, then `next` or the person's home. Never returns. */
async function finishSignIn(userId: number, next: string | null): Promise<never> {
  await signInFresh(userId);
  const user = getDb().select({ role: users.role }).from(users).where(eq(users.id, userId)).get();
  redirect(next ?? homeFor(user ?? { role: "grader" }));
}

/** Step 1: email (or username) + password. With two-step on, the browser gets the short-lived rg_2fa cookie instead of a session. */
export async function passwordSignIn(_prev: LoginStepState, formData: FormData): Promise<LoginStepState> {
  const login = String(formData.get("login") ?? "").trim().slice(0, 254);
  const password = String(formData.get("password") ?? "");
  const next = safeNext(formData.get("next"));
  const client = await publicActionClient();
  if (!client) return { step: "password", error: FORBIDDEN, login };
  if (!login || !password) return { step: "password", error: WRONG_PASSWORD, login };
  const result = await signInWithPassword(getDb(), { login, password: password.slice(0, 1024), clientKey: client });
  if (!result.ok) return { step: "password", error: result.reason === "rate_limited" ? waitText(result.retryAfterSec) : WRONG_PASSWORD, login };
  if (!result.twoStep) return finishSignIn(result.userId, next);
  (await cookies()).set(stepCookieName(), sealStep({ userId: result.userId, fingerprint: result.fingerprint, ...(next ? { next } : {}) }), stepCookieOptions());
  return { step: "code" };
}

/** Step 2: the authenticator code for the pending sign-in in rg_2fa. */
export async function submitTwoStepCode(_prev: LoginStepState, formData: FormData): Promise<LoginStepState> {
  if (!(await publicActionClient())) return { step: "code", error: FORBIDDEN };
  const store = await cookies();
  const pending = openStep(store.get(stepCookieName())?.value);
  if (!pending) {
    store.delete(stepCookieDeletion());
    return { step: "password", error: "Sign-in timed out — start again." };
  }
  const code = String(formData.get("code") ?? "").replace(/\s/g, "").slice(0, 8);
  const result = completeTwoStepSignIn(getDb(), pending, code);
  if (result.ok) return finishSignIn(result.userId, safeNext(pending.next));
  if (result.reason === "expired") {
    store.delete(stepCookieDeletion());
    return { step: "password", error: "Sign-in timed out — start again." };
  }
  // a wrong code mails the account owner a twostep_failed notice: send it now
  kickMailWorker();
  if (result.reason === "rate_limited") return { step: "code", error: waitText(result.retryAfterSec) };
  return { step: "code", error: "That code didn't work. Type the newest code from your authenticator app." };
}

/** "Use a different account": forget the pending two-step sign-in. */
export async function restartSignIn(): Promise<LoginStepState> {
  (await cookies()).delete(stepCookieDeletion());
  return { step: "password" };
}
