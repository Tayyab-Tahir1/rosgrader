"use server";

import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { endSession, getCurrentUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";

export async function logout(): Promise<void> {
  const user = await getCurrentUser();
  await endSession();
  if (user) audit(getDb(), { actorId: user.id, action: "auth.logout", target: `user:${user.id}` });
  // the login page then clears the browser cache and the service worker's (proxy: Clear-Site-Data "cache")
  redirect("/login?signedout=1");
}
