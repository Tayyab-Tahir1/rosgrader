/**
 * CSRF guard for mutating JSON route handlers (server actions already check Origin themselves).
 * The request's Origin must match the served host, or the configured public base URL.
 */
export function isSameOrigin(request: Request, baseUrl?: string): boolean {
  const origin = request.headers.get("origin");
  if (!origin || origin === "null") return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (host && originHost === host) return true;
  if (baseUrl) {
    try {
      return new URL(baseUrl).origin === new URL(origin).origin;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * CSRF guard for top-level form POSTs. Pages served with `Referrer-Policy: no-referrer` (/login, /invite) make browsers
 * send `Origin: null` on their own form submissions; then the browser-set `Sec-Fetch-Site: same-origin` (which page
 * scripts cannot forge) vouches for it instead.
 */
export function isSameOriginForm(request: Request, baseUrl?: string): boolean {
  if (isSameOrigin(request, baseUrl)) return true;
  const origin = request.headers.get("origin");
  return (origin === null || origin === "null") && request.headers.get("sec-fetch-site") === "same-origin";
}
