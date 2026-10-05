import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getDb } from "@/lib/db/db";
import type { AuthMethod, User } from "@/lib/db/schema";
import { homeFor } from "./home";
import { secureCookies, sessionCookieDeletion, sessionCookieName, sessionCookieOptions } from "./cookie";
import { createSession, destroySession, lookupSession } from "./session";
import type { Actor } from "./types";

/** The signed-in user for this request, or null. Memoised per request. */
export const getCurrentUser = cache(async (): Promise<User | null> => {
  const token = (await cookies()).get(sessionCookieName())?.value;
  if (!token) return null;
  return lookupSession(getDb(), token)?.user ?? null;
});

/** The raw rg_session cookie value of this request, or null (S33: keep this session when the password changes). */
export async function currentSessionToken(): Promise<string | null> {
  return (await cookies()).get(sessionCookieName())?.value ?? null;
}

/** How the current session signed in, or null when signed out or unknown. */
export async function currentAuthMethod(): Promise<AuthMethod | null> {
  const token = await currentSessionToken();
  if (!token) return null;
  return lookupSession(getDb(), token)?.authMethod ?? null;
}

/** For server components, actions and route handlers: redirect to /login unless signed in. */
export async function requireUser(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

/** Like requireUser, but graders are sent back to their own home. */
export async function requireAdmin(): Promise<User> {
  const user = await requireUser();
  if (user.role !== "admin") redirect(homeFor(user));
  return user;
}

export function actorOf(user: User): Actor {
  return { id: user.id, role: user.role };
}

export { homeFor };

/** Server Functions only: create a session and set the rg_session cookie. */
export async function startSession(userId: number, authMethod: AuthMethod): Promise<void> {
  const userAgent = (await headers()).get("user-agent");
  const { token, expiresAt } = createSession(getDb(), userId, { userAgent, authMethod });
  (await cookies()).set(sessionCookieName(), token, sessionCookieOptions(expiresAt, secureCookies()));
}

/** Server Functions only: destroy the current session and clear the cookie. */
export async function endSession(): Promise<void> {
  const store = await cookies();
  const token = store.get(sessionCookieName())?.value;
  if (token) destroySession(getDb(), token);
  store.delete(sessionCookieDeletion());
}

