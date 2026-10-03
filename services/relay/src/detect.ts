import type { Page } from "playwright-core";
import { ACTION_SELECTORS, COLLECT_SOURCE, HEADING_SELECTORS, maskPageText, type PageText, type RawPageText } from "./pagetext";
import { MOODLE, MS, type MsPageKind, PAGE_RULES, type PageRule } from "./selectors";

export type MoodlePageKind = "moodle_home" | "moodle_login" | "moodle_oidc" | "moodle_error";
export type PageKind = MsPageKind | MoodlePageKind | "unknown";

export interface Detection {
  kind: PageKind;
  /** Where the page is (origin only — never the query, which can carry OAuth state). */
  origin: string;
  /** Number-match digits, when shown. */
  number?: string;
  /** Matched the new-UI "Approve sign in" page (a rule with `numberByShape`). */
  approveUi?: boolean;
  /** The code-entry page shows "that code didn't work". */
  totpError?: boolean;
  /** The code-entry page says the code was texted. */
  viaSms?: boolean;
  /** Ids of the visible `<input>`s on an identity-provider page (ids only, never values). */
  inputs?: string[];
  /** Types of those inputs, in the same order. */
  inputTypes?: string[];
  /** Masked title, headings and control labels of an identity-provider page. */
  text?: PageText;
}

interface InPageArg {
  rules: readonly PageRule[];
  numberDisplay: readonly string[];
  numberShape: { digits: string; cues: readonly string[]; container: string; exclude: string };
  headingSelectors: readonly string[];
  totpError: readonly string[];
  smsHint: readonly string[];
  emailInput: readonly string[];
  identity: readonly string[];
  fatal: readonly string[];
  /** Also read the page's texts (identity-provider pages only). */
  describe: boolean;
  headings: readonly string[];
  actions: readonly string[];
}

interface InPageResult {
  kind: MsPageKind | "moodle_error" | "unknown";
  number?: string;
  approveUi?: boolean;
  totpError?: boolean;
  viaSms?: boolean;
  page?: RawPageText;
}

/**
 * Runs inside the page: the elements that may be the new-UI page's number-match number (rules in MS.numberShape).
 * Shared by detection and the RELAY_TRACE_PROOFS structure trace. Plain JavaScript for the reason given below.
 */
export const FIND_HEADING_SOURCE = `(selectors, sources) => {
  const visible = (el) => (el.checkVisibility ? el.checkVisibility({ visibilityProperty: true }) : el.getClientRects().length > 0);
  for (const el of Array.from(document.querySelectorAll(selectors))) {
    if (!visible(el)) continue;
    const own = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
    if (sources.some((source) => new RegExp(source, "i").test(own))) return el;
  }
  return null;
}`;

/**
 * Runs inside the page: the card around the matched heading, the elements in it that may be the new-UI page's
 * number-match number, and whether the card's text asks for a number (rules in MS.numberShape). Shared by detection
 * and the RELAY_TRACE_PROOFS structure trace.
 */
export const FIND_NUMBER_SOURCE = `(shape, heading) => {
  const digits = new RegExp(shape.digits);
  const shown = (el) => {
    if (!el.isConnected) return false;
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return false;
    if (style.clip && style.clip !== "auto") return false;
    const box = el.getBoundingClientRect();
    return box.width >= 4 && box.height >= 4;
  };
  const root = heading ? heading.closest(shape.container) || heading.parentElement || document.body : document.body;
  if (!root) return { root: null, candidates: [], cue: false };
  const words = root.innerText || "";
  const cue = shape.cues.some((source) => new RegExp(source, "i").test(words));
  const candidates = Array.from(root.querySelectorAll("*")).filter((el) => {
    if (el.children.length > 0 || !digits.test((el.textContent || "").trim())) return false;
    if (el.closest(shape.exclude) || !shown(el)) return false;
    const parent = el.parentElement;
    return !parent || !Array.from(parent.childNodes).some((node) => node.nodeType === 3 && (node.textContent || "").trim());
  });
  return { root, candidates, cue };
}`;

/**
 * Runs inside the page: one round trip per poll, evaluated against the rendered (visible) DOM only.
 * Kept as plain JavaScript source: the production loader (tsx/esbuild, keepNames) would otherwise inject helpers
 * such as `__name` into a serialized function, and those do not exist inside the page.
 */
const DETECT_SOURCE = `(arg, collect) => {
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
  // A known number element counts only when its whole visible text is the number (1–3 digits): an sr-only duplicate
  // inside it, or an empty one, is not a number.
  const knownNumber = () => {
    const digits = new RegExp(arg.numberShape.digits);
    for (const selector of arg.numberDisplay) {
      for (const el of Array.from(document.querySelectorAll(selector))) {
        if (visible(el) && digits.test((el.innerText || "").trim())) return el;
      }
    }
    return null;
  };
  const text = document.body ? document.body.innerText : "";
  const findNumber = ${FIND_NUMBER_SOURCE};
  const matchingHeading = (sources) => (${FIND_HEADING_SOURCE})(arg.headingSelectors.join(","), sources);
  const finish = (result) => {
    if (arg.describe) result.page = collect({ headings: arg.headings, actions: arg.actions });
    return result;
  };
  for (const rule of arg.rules) {
    const bySelector = rule.visible ? anyVisible(rule.visible) !== null : false;
    const byText = rule.text ? rule.text.some((source) => new RegExp(source, "i").test(text)) : false;
    const heading = rule.heading ? matchingHeading(rule.heading) : null;
    const byHeading = heading !== null;
    if (!bySelector && !byText && !byHeading) continue;
    const result = { kind: rule.kind };
    if (rule.numberByShape) {
      result.approveUi = true;
      const shown = knownNumber();
      // A known number element counts as it is; a number found by its shape only when the card asks for a number.
      const found = shown ? null : findNumber(arg.numberShape, heading);
      const digits = shown
        ? shown.innerText.trim()
        : found.cue && found.candidates.length === 1
          ? (found.candidates[0].textContent || "").trim()
          : "";
      if (digits) {
        result.kind = "number_match";
        result.number = digits;
      }
    }
    if (rule.kind === "number_match") {
      const el = knownNumber();
      if (el) result.number = el.innerText.trim();
    }
    if (rule.kind === "totp") {
      result.totpError = anyVisible(arg.totpError) !== null;
      result.viaSms = arg.smsHint.some((source) => new RegExp(source, "i").test(text));
    }
    if (rule.kind === "password") {
      // Both boxes on screen: the combined first page, unless the identity banner shows the email was already given.
      const email = anyVisible(arg.emailInput);
      if (email && (!email.value || anyVisible(arg.identity) === null)) result.kind = "email";
    }
    return finish(result);
  }
  if (arg.fatal.some((selector) => Array.from(document.querySelectorAll(selector)).some((el) => visible(el)))) {
    return { kind: "moodle_error" };
  }
  return finish({ kind: "unknown" });
}`;

function inPage(arg: InPageArg): string {
  return `(${DETECT_SOURCE})(${JSON.stringify(arg)}, ${COLLECT_SOURCE})`;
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
      const found = await page.evaluate<InPageResult>(inPage({ rules: [], numberDisplay: [], numberShape: MS.numberShape, headingSelectors: [], totpError: [], smsHint: [], emailInput: [], identity: [], fatal: MOODLE.fatalError, describe: false, headings: [], actions: [] }));
      if (found.kind === "moodle_error") return { kind: "moodle_error", origin };
      if (url.pathname.startsWith(MOODLE.loginPathPrefix)) return { kind: "moodle_login", origin };
      if (url.pathname.startsWith(MOODLE.oidcPathPrefix)) return { kind: "moodle_oidc", origin };
      return { kind: "moodle_home", origin };
    }
    const result = await page.evaluate<InPageResult>(
      inPage({
        rules: PAGE_RULES,
        numberDisplay: MS.numberDisplay,
        numberShape: MS.numberShape,
        headingSelectors: HEADING_SELECTORS,
        totpError: MS.totpError,
        smsHint: MS.smsHint,
        emailInput: MS.emailInput,
        identity: MS.identityBanner,
        fatal: [],
        describe: true,
        headings: HEADING_SELECTORS,
        actions: ACTION_SELECTORS,
      }),
    );
    const { page: raw, ...detected } = result;
    if (!raw) return { ...detected, origin };
    const text = maskPageText(raw);
    return { ...detected, origin, text, inputs: text.inputs.map((i) => i.id).filter(Boolean), inputTypes: text.inputs.map((i) => i.type) };
  } catch (error) {
    if (isNavigationRace(error)) return { kind: "unknown", origin };
    throw error;
  }
}
