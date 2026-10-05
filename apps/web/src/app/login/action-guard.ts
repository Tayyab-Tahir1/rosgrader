import "server-only";
import { cookies, headers } from "next/headers";
import { stepCookieDeletion } from "@/lib/auth/password/step-cookie";
import { startSession } from "@/lib/auth/server";
import { baseUrl } from "@/lib/auth/invites";
import { clientKey } from "@/lib/auth/uniid/client-limit";

function sameOrigin(h: Headers): boolean {
  const origin = h.get("origin");
  if (!origin || origin === "null") return false;
  try {
    const url = new URL(origin);
    const host = h.get("x-forwarded-host") ?? h.get("host");
    return url.host === host || url.origin === new URL(baseUrl()).origin;
  } catch {
    return false;
  }
}

/**
 * For the public sign-in actions (/login, /login/forgot, /password, /invite). Next refuses a cross-origin action
 * itself but lets one without any Origin header through; a real browser page always sends it, so refuse those too.
 * Returns the rate-limit client key when the request may go on.
 */
export async function publicActionClient(): Promise<string | null> {
  const h = await headers();
  return sameOrigin(h) ? clientKey(h) : null;
}

/** "Too many attempts" with the wait, in whole minutes. */
export function waitText(retryAfterSec?: number): string {
  const minutes = Math.max(1, Math.ceil((retryAfterSec ?? 60) / 60));
  return `Too many attempts. Wait about ${minutes} min and try again.`;
}

/** A password session for `userId`; a pending two-step sign-in (rg_2fa) in this browser is dropped. */
export async function signInFresh(userId: number): Promise<void> {
  (await cookies()).delete(stepCookieDeletion());
  await startSession(userId, "password");
}

export const FORBIDDEN = "This form has to be sent from the ROSGrader page. Reload the page and try again.";
