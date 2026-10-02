import { type Browser, chromium } from "playwright-core";
import type { AttemptRunner } from "./attempts";
import { type DriverTiming, LoginDriver } from "./driver";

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
