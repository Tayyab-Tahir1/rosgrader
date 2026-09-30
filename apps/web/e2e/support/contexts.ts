import type { Browser, BrowserContext, BrowserContextOptions } from "@playwright/test";

/**
 * Extra browser contexts (one per signed-in user) are opened on the worker-scoped browser, which outlives the
 * test file: close them after each test so their pages (analysis polling, draft autosave, dev HMR) stop loading
 * the dev server for the specs that run later.
 */
const open: BrowserContext[] = [];

export async function newContext(browser: Browser, options?: BrowserContextOptions): Promise<BrowserContext> {
  const context = await browser.newContext(options);
  open.push(context);
  return context;
}

export async function closeContexts(): Promise<void> {
  await Promise.all(open.splice(0).map((c) => c.close().catch(() => undefined)));
}
