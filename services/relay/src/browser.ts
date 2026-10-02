import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import type { AttemptRunner } from "./attempts";
import { type DriverTiming, LoginDriver } from "./driver";
import { PAGE_GUARD_SOURCE } from "./guided";
import { normalizeWwwroot } from "./token";

export interface BrowserOptions {
  /** Playwright channel: "chrome" in production (system Google Chrome); "" = Playwright's Chromium (tests). */
  channel: string;
  headless: boolean;
  wwwroot: string;
  idpOrigins: readonly string[];
  timing: DriverTiming;
  /** Injected in tests to observe the browser; defaults to Playwright's chromium.launch. */
  launch?: (options: BrowserOptions) => Promise<Browser>;
}

async function launch(options: BrowserOptions): Promise<Browser> {
  return chromium.launch({
    channel: options.channel || undefined,
    headless: options.headless,
  });
}

/**
 * Main-frame navigations may only go to Microsoft / Moodle origins we trust. Anything else (a federated sign-in
 * domain typed into a guided field, an open redirect) is failed before a request is made, so foreign page scripts
 * never run in this browser (which can reach loopback, the LAN and the tailnet). Subresources and iframes are free.
 * Done over CDP `Fetch` because Playwright's own routing does not see the hops of a redirect chain, and any hop
 * of a chain can leave the allow-list. Chromium only, which is all the relay uses.
 */
async function guardNavigation(context: BrowserContext, page: Page, allowed: ReadonlySet<string>, onBlocked: () => void): Promise<void> {
  const session = await context.newCDPSession(page);
  const mainFrame = ((await session.send("Page.getFrameTree")) as { frameTree: { frame: { id: string } } }).frameTree.frame.id;
  session.on("Fetch.requestPaused", (event: { requestId: string; frameId: string; resourceType: string; request: { url: string } }) => {
    let origin = "";
    try {
      origin = new URL(event.request.url).origin;
    } catch {
      // an unparsable URL is not allowed either
    }
    if (event.resourceType === "Document" && event.frameId === mainFrame && !allowed.has(origin)) {
      onBlocked();
      void session.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" }).catch(() => undefined);
      return;
    }
    void session.send("Fetch.continueRequest", { requestId: event.requestId }).catch(() => undefined);
  });
  await session.send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }] });
}

/**
 * One fresh browser + incognito context per attempt; both are closed when the attempt settles
 * (success, error, timeout or cancel), so no cookie or page state outlives an attempt.
 */
export function browserRunner(options: BrowserOptions): AttemptRunner {
  return async (creds, io) => {
    const browser = await (options.launch ?? launch)(options);
    try {
      const context = await browser.newContext({
        locale: "en-US",
        timezoneId: "Europe/Tallinn",
        viewport: { width: 1280, height: 860 },
        acceptDownloads: false,
        serviceWorkers: "block",
      });
      // No tracing, video or HAR is ever enabled on relay contexts (credentials are typed there). The only screenshot is
      // the guided-step viewport PNG (guided.ts): password inputs painted over, kept in memory, never logged or stored.
      // Cancel/timeout closes the context at once, so a pending navigation fails instead of running on.
      const onAbort = () => void context.close().catch(() => undefined);
      io.signal.addEventListener("abort", onAbort, { once: true });
      try {
        const page = await context.newPage();
        const allowed = new Set([...options.idpOrigins, new URL(normalizeWwwroot(options.wwwroot)).origin]);
        let navigationBlocked = false;
        await guardNavigation(context, page, allowed, () => {
          navigationBlocked = true;
        });
        await context.addInitScript(PAGE_GUARD_SOURCE);
        // The relay never needs a second window: close any popup a page opens.
        context.on("page", (popup) => void popup.close().catch(() => undefined));
        const driver = new LoginDriver({
          page,
          request: context.request,
          wwwroot: options.wwwroot,
          idpOrigins: options.idpOrigins,
          timing: options.timing,
          commands: io.commands,
          signal: io.signal,
          emit: io.emit,
          trace: io.trace,
          navigationBlocked: () => navigationBlocked,
        });
        return await driver.run(creds);
      } finally {
        io.signal.removeEventListener("abort", onAbort);
        await context.close().catch(() => undefined);
      }
    } finally {
      await browser.close().catch(() => undefined);
    }
  };
}
