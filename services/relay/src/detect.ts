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
}

interface InPageArg {
  rules: readonly PageRule[];
  numberDisplay: readonly string[];
  totpError: readonly string[];
}

interface InPageResult {
  kind: MsPageKind | "unknown";
  number?: string;
  totpError?: boolean;
}

/** Runs inside the page: one round trip per poll, evaluated against the rendered (visible) DOM only. */
function detectInPage(arg: InPageArg): InPageResult {
  const visible = (el: Element): boolean => {
    const html = el as HTMLElement;
    if (!html.isConnected) return false;
    const style = window.getComputedStyle(html);
    if (style.visibility === "hidden" || style.display === "none") return false;
    return html.getClientRects().length > 0;
  };
  const anyVisible = (selectors: readonly string[]): Element | null => {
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
    const result: InPageResult = { kind: rule.kind };
    if (rule.kind === "number_match") {
      const el = anyVisible(arg.numberDisplay);
      const digits = el ? (el.textContent ?? "").replace(/\D/g, "") : "";
      if (digits) result.number = digits.slice(0, 4);
    }
    if (rule.kind === "totp") result.totpError = anyVisible(arg.totpError) !== null;
    return result;
  }
  return { kind: "unknown" };
}

function moodleErrorVisible(selectors: readonly string[]): boolean {
  return selectors.some((selector) =>
    Array.from(document.querySelectorAll(selector)).some((el) => (el as HTMLElement).getClientRects().length > 0),
  );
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
      if (await page.evaluate(moodleErrorVisible, MOODLE.fatalError)) return { kind: "moodle_error", origin };
      if (url.pathname.startsWith(MOODLE.loginPathPrefix)) return { kind: "moodle_login", origin };
      if (url.pathname.startsWith(MOODLE.oidcPathPrefix)) return { kind: "moodle_oidc", origin };
      return { kind: "moodle_home", origin };
    }
    const result = await page.evaluate(detectInPage, {
      rules: PAGE_RULES,
      numberDisplay: MS.numberDisplay,
      totpError: MS.totpError,
    });
    return { ...result, origin };
  } catch (error) {
    if (isNavigationRace(error)) return { kind: "unknown", origin };
    throw error;
  }
}
