import { decrypt, encrypt } from "@/lib/crypto";
import { secureCookies } from "../cookie";

/** S33: a password sign-in waiting for its authenticator code (httpOnly, encrypted, 5 minutes). */
export interface PendingTwoStep {
  userId: number;
  /** Fingerprint of the password hash the first step checked: a password change in between voids the cookie. */
  fingerprint: string;
  next?: string;
}

export const STEP_COOKIE = "rg_2fa";
export const STEP_COOKIE_MAX_AGE_S = 5 * 60;
/** `rg_uniid` is sealed with the same key: the kind keeps one cookie from being replayed as the other. */
const KIND = "2fa";

export function stepCookieName(): string {
  return secureCookies() ? `__Host-${STEP_COOKIE}` : STEP_COOKIE;
}

export function stepCookieOptions(): { httpOnly: true; secure: boolean; sameSite: "strict"; path: "/"; maxAge: number } {
  return { httpOnly: true, secure: secureCookies(), sameSite: "strict", path: "/", maxAge: STEP_COOKIE_MAX_AGE_S };
}

/** For deleting it: the same attributes (a `__Host-` cookie is only replaced by one that is also Secure, Path=/). */
export function stepCookieDeletion(): { name: string; httpOnly: true; secure: boolean; sameSite: "strict"; path: "/" } {
  const { httpOnly, secure, sameSite, path } = stepCookieOptions();
  return { name: stepCookieName(), httpOnly, secure, sameSite, path };
}

export function sealStep(pending: PendingTwoStep, now = Date.now()): string {
  return encrypt(JSON.stringify({ kind: KIND, ...pending, exp: now + STEP_COOKIE_MAX_AGE_S * 1000 }));
}

export function openStep(value: string | undefined, now = Date.now()): PendingTwoStep | null {
  if (!value) return null;
  try {
    const data = JSON.parse(decrypt(value)) as Partial<PendingTwoStep> & { kind?: unknown; exp?: unknown };
    if (data.kind !== KIND || typeof data.userId !== "number" || typeof data.fingerprint !== "string" || typeof data.exp !== "number" || data.exp < now) return null;
    return { userId: data.userId, fingerprint: data.fingerprint, ...(typeof data.next === "string" && data.next ? { next: data.next } : {}) };
  } catch {
    return null;
  }
}
