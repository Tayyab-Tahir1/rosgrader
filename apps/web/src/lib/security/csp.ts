/**
 * Content-Security-Policy for every HTML response (set per request in proxy.ts with a fresh nonce).
 * Scripts: only same-origin files and nonce'd inline scripts ('strict-dynamic' lets Next's loader add chunks).
 * Styles keep 'unsafe-inline': Radix injects <style> tags and React sets style attributes at runtime; style
 * injection cannot execute script, so the XSS boundary is script-src.
 */
export function buildCsp(nonce: string, { dev }: { dev: boolean }): string {
  const policy: [string, ...string[]][] = [
    ["default-src", "'self'"],
    ["script-src", "'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])],
    ["style-src", "'self'", "'unsafe-inline'"],
    ["img-src", "'self'", "blob:", "data:"],
    ["font-src", "'self'"],
    ["connect-src", "'self'"],
    ["object-src", "'none'"],
    ["base-uri", "'self'"],
    ["form-action", "'self'"],
    ["frame-ancestors", "'none'"],
    ...(dev ? [] : ([["upgrade-insecure-requests"]] as [string][])),
  ];
  return policy.map((d) => d.join(" ")).join("; ");
}

/** Parse a policy into { directive: sources[] } (used by tests and diagnostics). */
export function directives(csp: string): Record<string, string[]> {
  return Object.fromEntries(
    csp
      .split(";")
      .map((part) => part.trim().split(/\s+/))
      .filter((parts) => parts[0])
      .map(([name, ...sources]) => [name, sources]),
  );
}

export function newNonce(): string {
  return Buffer.from(crypto.randomUUID()).toString("base64");
}
