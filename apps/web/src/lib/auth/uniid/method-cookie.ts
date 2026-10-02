import { secureCookies } from "../cookie";

/**
 * The verification method this browser picked last time (S16): the method **type** only, never Microsoft's label or a
 * phone number. Kept in this browser (httpOnly, SameSite=Lax, 180 days), sent to the relay as `preferredMethod` with
 * the next attempt, and never stored or logged on the server. "Use a different method next time" deletes it.
 */
export const METHOD_TYPES = ["push", "app_code", "sms", "call"] as const;
export type MethodType = (typeof METHOD_TYPES)[number];

export const METHOD_COOKIE = "rg_method";
export const METHOD_COOKIE_MAX_AGE_S = 180 * 24 * 60 * 60;

export function isMethodType(value: unknown): value is MethodType {
  return typeof value === "string" && (METHOD_TYPES as readonly string[]).includes(value);
}

export function methodCookieName(): string {
  return secureCookies() ? `__Host-${METHOD_COOKIE}` : METHOD_COOKIE;
}

export function methodCookieOptions() {
  return { httpOnly: true, secure: secureCookies(), sameSite: "lax" as const, path: "/", maxAge: METHOD_COOKIE_MAX_AGE_S };
}

/** For deleting it: the same attributes (a `__Host-` cookie is only replaced by one that is also Secure, Path=/). */
export function methodCookieDeletion() {
  const { httpOnly, secure, sameSite, path } = methodCookieOptions();
  return { name: methodCookieName(), httpOnly, secure, sameSite, path };
}

/** The remembered type, or undefined for a missing or tampered value. */
export function readMethod(value: string | undefined): MethodType | undefined {
  return isMethodType(value) ? value : undefined;
}

interface CookieWriter {
  set(name: string, value: string, options: ReturnType<typeof methodCookieOptions>): unknown;
}

/** Remember a chosen type. Anything that is not a known type is ignored (the relay's answer is checked, not trusted). */
export function rememberMethod(store: CookieWriter, type: unknown): boolean {
  if (!isMethodType(type)) return false;
  store.set(methodCookieName(), type, methodCookieOptions());
  return true;
}
