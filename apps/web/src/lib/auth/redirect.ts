const PROBE_ORIGIN = "http://rosgrader.invalid";

/**
 * Only allow same-site relative paths as post-login redirect targets. Parses the value the way the
 * browser will (the URL parser drops tabs/newlines, so "/\t/evil" would become "//evil").
 */
export function safeNext(next: unknown): string | null {
  if (typeof next !== "string" || !next.startsWith("/") || /[\u0000-\u001f\\]/.test(next)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(next, PROBE_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== PROBE_ORIGIN) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}
