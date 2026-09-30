export const SESSION_COOKIE = "rg_session";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export function sessionCookieOptions(expires: Date, secure: boolean) {
  return { httpOnly: true, secure, sameSite: "lax" as const, path: "/", expires };
}

export function secureCookies(): boolean {
  return process.env.NODE_ENV === "production";
}
