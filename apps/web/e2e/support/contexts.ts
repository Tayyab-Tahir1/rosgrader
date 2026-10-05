import type { Browser, BrowserContext, BrowserContextOptions } from "@playwright/test";

/**
 * Extra browser contexts (one per signed-in user) are opened on the worker-scoped browser, which outlives the
 * test file: close them after each test so their pages (analysis polling, draft autosave, dev HMR) stop loading
 * the dev server for the specs that run later.
 */
const open: BrowserContext[] = [];
let clients = 0;

/**
 * A client address of its own for each context (S33): the app rate-limits sign-ins, invite accepts and password links
 * per client (`x-forwarded-for`, one trusted hop; e2e has no proxy), so the suite as a whole never hits a limit meant
 * for one person. Never a test-mode bypass.
 */
export function clientHeaders(): Record<string, string> {
  clients += 1;
  return { "x-forwarded-for": `10.33.${Math.floor(clients / 250) % 250}.${(clients % 250) + 1}` };
}

export async function newContext(browser: Browser, options?: BrowserContextOptions): Promise<BrowserContext> {
  const context = await browser.newContext({ ...options, extraHTTPHeaders: { ...clientHeaders(), ...options?.extraHTTPHeaders } });
  open.push(context);
  return context;
}

export async function closeContexts(): Promise<void> {
  await Promise.all(open.splice(0).map((c) => c.close().catch(() => undefined)));
}
