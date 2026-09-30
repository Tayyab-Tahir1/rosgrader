/** Development cookie name; production uses the __Host- prefix (Secure, Path=/, no Domain). */
export const SESSION_COOKIE = "rg_session";
/** Sliding idle timeout. */
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
/** Absolute lifetime, however active the session is. */
export const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function secureCookies(): boolean {
  return process.env.NODE_ENV === "production";
}

export function sessionCookieName(): string {
  return secureCookies() ? `__Host-${SESSION_COOKIE}` : SESSION_COOKIE;
}

export function sessionCookieOptions(expires: Date, secure: boolean) {
  return { httpOnly: true, secure, sameSite: "lax" as const, path: "/", expires };
}
