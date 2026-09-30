import { type NextRequest, NextResponse } from "next/server";
import { SESSION_TTL_MS, secureCookies, sessionCookieName, sessionCookieOptions } from "@/lib/auth/cookie";

const PUBLIC_PREFIXES = ["/login", "/invite/", "/not-invited", "/about", "/mockup", "/logout"];

function isPublic(pathname: string): boolean {
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(p.endsWith("/") ? p : `${p}/`));
}

/**
 * Optimistic gate only: bounce cookie-less requests to /login and slide the cookie's expiry on GETs.
 * Real authorization happens in pages, actions and route handlers (requireUser/requireAdmin).
 */
export function proxy(request: NextRequest) {
  const token = request.cookies.get(sessionCookieName())?.value;
  const { pathname, search } = request.nextUrl;
  if (!token && !isPublic(pathname) && pathname !== "/") {
    const url = new URL("/login", request.url);
    url.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(url);
  }
  const response = NextResponse.next();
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
