import { decrypt, encrypt } from "@/lib/crypto";
import { secureCookies } from "../cookie";

/** Ties a relay attempt to the browser that started it (httpOnly, encrypted, short-lived). */
export interface PendingAttempt {
  attemptId: string;
  /** The email typed on /login (normalised); the Moodle profile email must match it. */
  email: string;
  invite?: string;
  next?: string;
  /** "connect": a signed-in admin connecting their Moodle access (Admin → Moodle connection), not a sign-in. */
  purpose?: "connect";
  /** The signed-in admin, for `purpose: "connect"`. */
  userId?: number;
}

export const ATTEMPT_COOKIE = "rg_uniid";
export const ATTEMPT_COOKIE_MAX_AGE_S = 4 * 60;

export function attemptCookieName(): string {
  return secureCookies() ? `__Host-${ATTEMPT_COOKIE}` : ATTEMPT_COOKIE;
}

export function attemptCookieOptions() {
  return { httpOnly: true, secure: secureCookies(), sameSite: "strict" as const, path: "/", maxAge: ATTEMPT_COOKIE_MAX_AGE_S };
}

/** For deleting it: the same attributes (a `__Host-` cookie is only replaced by one that is also Secure, Path=/). */
export function attemptCookieDeletion() {
  const { httpOnly, secure, sameSite, path } = attemptCookieOptions();
  return { name: attemptCookieName(), httpOnly, secure, sameSite, path };
}

export function sealAttempt(pending: PendingAttempt, now = Date.now()): string {
  return encrypt(JSON.stringify({ ...pending, exp: now + ATTEMPT_COOKIE_MAX_AGE_S * 1000 }));
}

export function openAttempt(value: string | undefined, now = Date.now()): PendingAttempt | null {
  if (!value) return null;
  try {
    const data = JSON.parse(decrypt(value)) as PendingAttempt & { exp?: number };
    if (typeof data.attemptId !== "string" || typeof data.email !== "string" || typeof data.exp !== "number" || data.exp < now) return null;
    const connect = data.purpose === "connect" && typeof data.userId === "number" ? { purpose: "connect" as const, userId: data.userId } : {};
    return { attemptId: data.attemptId, email: data.email, invite: data.invite || undefined, next: data.next || undefined, ...connect };
  } catch {
    return null;
  }
}
