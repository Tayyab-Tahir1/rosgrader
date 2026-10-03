"use server";

import { audit } from "@/lib/audit";
import { endSession, getCurrentUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";

export async function logout(): Promise<void> {
  const user = await getCurrentUser();
  await endSession();
  if (user) audit(getDb(), { actorId: user.id, action: "auth.logout", target: `user:${user.id}` });
  // No redirect here: the caller leaves with a full page load of /login?signedout=1 (components/shell/sign-out.ts),
  // where InstallHint empties the service worker's cache. Pages are no-store, so nothing else is cached.
}
