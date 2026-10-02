"use server";

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { DevIdentityProvider, devLoginEnabled } from "@/lib/auth/dev-provider";
import { admitIdentity } from "@/lib/auth/gate";
import { safeNext } from "@/lib/auth/redirect";
import type { VerifiedIdentity } from "@/lib/auth/types";
import { homeFor, startSession } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { users } from "@/lib/db/schema";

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
