import type { Page } from "playwright-core";
import { MOODLE, MS, type MsPageKind, PAGE_RULES, type PageRule } from "./selectors";

export type MoodlePageKind = "moodle_home" | "moodle_login" | "moodle_oidc" | "moodle_error";
export type PageKind = MsPageKind | MoodlePageKind | "unknown";

export interface Detection {
  kind: PageKind;
  /** Where the page is (origin only — never the query, which can carry OAuth state). */
  origin: string;
  /** Number-match digits, when shown. */
  number?: string;
  /** The code-entry page shows "that code didn't work". */
  totpError?: boolean;
  /** Ids of the visible `<input>`s on an identity-provider page (ids only, never values). */
  inputs?: string[];
}

interface InPageArg {
  rules: readonly PageRule[];
  numberDisplay: readonly string[];
  totpError: readonly string[];
  emailInput: readonly string[];
  identity: readonly string[];
  fatal: readonly string[];
}

interface InPageResult {
  kind: MsPageKind | "moodle_error" | "unknown";
  number?: string;
  totpError?: boolean;
  inputs?: string[];
}

/**
 * Runs inside the page: one round trip per poll, evaluated against the rendered (visible) DOM only.
 * Kept as plain JavaScript source: the production loader (tsx/esbuild, keepNames) would otherwise inject helpers
 * such as `__name` into a serialized function, and those do not exist inside the page.
 */
const DETECT_SOURCE = `(arg) => {
  const visible = (el) => {
    if (!el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return false;
    return el.getClientRects().length > 0;
  };
  const anyVisible = (selectors) => {
    for (const selector of selectors) {
      for (const el of Array.from(document.querySelectorAll(selector))) {
        if (visible(el)) return el;
      }
    }
    return null;
  };
  const text = document.body ? document.body.innerText : "";
  for (const rule of arg.rules) {
    const bySelector = rule.visible ? anyVisible(rule.visible) !== null : false;
    const byText = rule.text ? rule.text.some((source) => new RegExp(source, "i").test(text)) : false;
    if (!bySelector && !byText) continue;
    const result = { kind: rule.kind };
    if (rule.kind === "number_match") {
      const el = anyVisible(arg.numberDisplay);
      const digits = el ? (el.textContent || "").replace(/\\D/g, "") : "";
      if (digits) result.number = digits.slice(0, 4);
    }
    if (rule.kind === "totp") result.totpError = anyVisible(arg.totpError) !== null;
    if (rule.kind === "password") {
      // Both boxes on screen: the combined first page, unless the identity banner shows the email was already given.
      const email = anyVisible(arg.emailInput);
      if (email && (!email.value || anyVisible(arg.identity) === null)) result.kind = "email";
    }
    result.inputs = Array.from(document.querySelectorAll("input"))
      .filter((el) => visible(el) && /^[A-Za-z0-9_-]{1,40}$/.test(el.id))
      .map((el) => el.id);
    return result;
  }
  if (arg.fatal.some((selector) => Array.from(document.querySelectorAll(selector)).some((el) => visible(el)))) {
    return { kind: "moodle_error" };
  }
  return { kind: "unknown" };
}`;

function inPage(arg: InPageArg): string {
  return `(${DETECT_SOURCE})(${JSON.stringify(arg)})`;
}

function isNavigationRace(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return /Execution context was destroyed|navigation|Target closed|frame was detached|Cannot find context/i.test(message);
}

/** Classify the current page. Never throws for navigation races: those read as "unknown". */
export async function detectPage(page: Page, moodleOrigin: string): Promise<Detection> {
  let url: URL;
  try {
    url = new URL(page.url());
  } catch {
    return { kind: "unknown", origin: "" };
  }
  const origin = url.origin;
  try {
    if (origin === moodleOrigin) {
      const found = await page.evaluate<InPageResult>(inPage({ rules: [], numberDisplay: [], totpError: [], emailInput: [], identity: [], fatal: MOODLE.fatalError }));
      if (found.kind === "moodle_error") return { kind: "moodle_error", origin };
      if (url.pathname.startsWith(MOODLE.loginPathPrefix)) return { kind: "moodle_login", origin };
      if (url.pathname.startsWith(MOODLE.oidcPathPrefix)) return { kind: "moodle_oidc", origin };
      return { kind: "moodle_home", origin };
    }
    const result = await page.evaluate<InPageResult>(
      inPage({
        rules: PAGE_RULES,
        numberDisplay: MS.numberDisplay,
        totpError: MS.totpError,
        emailInput: MS.emailInput,
        identity: MS.identityBanner,
        fatal: [],
      }),
    );
    return { ...result, origin };
  } catch (error) {
    if (isNavigationRace(error)) return { kind: "unknown", origin };
    throw error;
  }
}
