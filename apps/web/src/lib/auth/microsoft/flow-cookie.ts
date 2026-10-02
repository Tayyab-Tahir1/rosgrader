import { decrypt, encrypt } from "@/lib/crypto";
import { secureCookies } from "../cookie";
import type { FlowState } from "./oidc";

/** Ties a Microsoft sign-in to the browser that started it (httpOnly, AES-GCM encrypted, 10 minutes). */
export const FLOW_COOKIE = "rg_ms";
export const FLOW_COOKIE_MAX_AGE_S = 10 * 60;

export function flowCookieName(): string {
  return secureCookies() ? `__Host-${FLOW_COOKIE}` : FLOW_COOKIE;
}

/** Lax, not Strict: the callback is a top-level navigation from login.microsoftonline.com. */
export function flowCookieOptions() {
  return { httpOnly: true, secure: secureCookies(), sameSite: "lax" as const, path: "/", maxAge: FLOW_COOKIE_MAX_AGE_S };
}

/** For deleting it: the same attributes (a `__Host-` cookie is only replaced by one that is also Secure, Path=/). */
export function flowCookieDeletion() {
  const { httpOnly, secure, sameSite, path } = flowCookieOptions();
  return { name: flowCookieName(), httpOnly, secure, sameSite, path };
}

export function sealFlow(flow: FlowState, now = Date.now()): string {
  return encrypt(JSON.stringify({ ...flow, exp: now + FLOW_COOKIE_MAX_AGE_S * 1000 }));
}

const str = (value: unknown) => (typeof value === "string" && value ? value : undefined);

export function openFlow(value: string | undefined, now = Date.now()): FlowState | null {
  if (!value) return null;
  try {
    const data = JSON.parse(decrypt(value)) as Record<string, unknown>;
    const { state, nonce, codeVerifier, exp } = data;
    if (typeof state !== "string" || typeof nonce !== "string" || typeof codeVerifier !== "string" || typeof exp !== "number" || exp < now) return null;
    const flow: FlowState = { state, nonce, codeVerifier };
    const invite = str(data.invite);
    const next = str(data.next);
    const loginHint = str(data.loginHint);
    return { ...flow, ...(invite ? { invite } : {}), ...(next ? { next } : {}), ...(loginHint ? { loginHint } : {}) };
  } catch {
    return null;
  }
}
