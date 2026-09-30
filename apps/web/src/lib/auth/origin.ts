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
