import { type NextRequest, NextResponse } from "next/server";
import { SESSION_TTL_MS, secureCookies, sessionCookieName, sessionCookieOptions } from "@/lib/auth/cookie";
import { buildCsp, newNonce } from "@/lib/security/csp";

const PUBLIC_PREFIXES = ["/login", "/invite/", "/not-invited", "/about", "/mockup", "/logout", "/healthz"];

function isPublic(pathname: string): boolean {
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(p.endsWith("/") ? p : `${p}/`));
}

/** Pass the request on with a per-request CSP nonce; Next reads it from the request's CSP header. */
function nextWithCsp(request: NextRequest): NextResponse {
  const nonce = newNonce();
  const csp = buildCsp(nonce, { dev: process.env.NODE_ENV === "development" });
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

/**
 * Optimistic gate only: bounce cookie-less requests to /login and slide the cookie's expiry on GETs.
 * Real authorization happens in pages, actions and route handlers (requireUser/requireAdmin).
 * Also attaches the Content-Security-Policy (see lib/security/csp.ts).
 */
export function proxy(request: NextRequest) {
  const token = request.cookies.get(sessionCookieName())?.value;
  const { pathname, search } = request.nextUrl;
  if (!token && !isPublic(pathname) && pathname !== "/") {
    const url = new URL("/login", request.url);
    url.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(url);
  }
  const response = nextWithCsp(request);
  // Only on plain navigations: login/logout server actions (POST) set or clear the cookie themselves.
  if (token && request.method === "GET") {
    const expires = new Date(Date.now() + SESSION_TTL_MS);
    response.cookies.set(sessionCookieName(), token, sessionCookieOptions(expires, secureCookies()));
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|.*\\.(?:png|svg|jpg|ico|woff2?)$).*)"],
};
