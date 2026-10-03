"use server";

import { audit } from "@/lib/audit";
import { endSession, getCurrentUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";

export async function logout(): Promise<void> {
  const user = await getCurrentUser();
  // audited first: a failing audit write must not turn a finished sign-out into an error page
  try {
    if (user) audit(getDb(), { actorId: user.id, action: "auth.logout", target: `user:${user.id}` });
  } catch (error) {
    console.error("[auth] logout audit failed:", error instanceof Error ? error.message : error);
  }
  await endSession();
  // No redirect here: the caller leaves with a full page load of /login?signedout=1 (components/shell/sign-out.ts),
  // where InstallHint empties the service worker's cache. Pages are no-store, so nothing else is cached.
}
