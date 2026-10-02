/**
 * What a Microsoft page says, reduced to what is safe to log or show an operator: titles, headings and control
 * labels with every email, phone-like string and digit run of three or more replaced by a mask. Input *values* are
 * never read. The page-side collector (`COLLECT_SOURCE`) is plain JavaScript for the reason given in detect.ts.
 */

export const MASK = "•••";
export const HEADING_SELECTORS = ["h1", "h2", "[role=heading]", "#idDiv_SAOTCAS_Title", ".text-title"] as const;
export const ACTION_SELECTORS = ["button", "a[href]", "[role=button]", 'input[type="submit"]', 'input[type="button"]'] as const;

const MAX_HEADINGS = 3;
const HEADING_CHARS = 80;
const MAX_ACTIONS = 8;
const ACTION_CHARS = 40;
const TITLE_CHARS = 80;

const EMAIL = /[^\s@<>()"']+@[^\s@<>()"']+\.[^\s@<>()"']+/g;
const PHONE = /[+(]?\d[\d\s().-]{5,}\d/g;
const DIGIT_RUN = /\d{3,}/g;

const ANY_DIGITS = /\d+/g;

/**
 * Masks, collapses whitespace and shortens. Masking comes first so a cut can never expose half a secret. `allDigits`
 * masks every digit run, not only runs of three or more.
 */
export function maskText(text: string, max: number, allDigits = false): string {
  const masked = text
    .replace(/\s+/g, " ")
    .replace(EMAIL, MASK)
    .replace(PHONE, MASK)
    .replace(allDigits ? ANY_DIGITS : DIGIT_RUN, MASK)
    .trim();
  return masked.length > max ? `${masked.slice(0, max - 1)}…` : masked;
}

export interface PageInput {
  /** The element id when it is a plain identifier, else "". */
  id: string;
  type: string;
}

export interface PageText {
  title: string;
  headings: string[];
  actions: string[];
  inputs: PageInput[];
}

/** What the page-side collector returns: raw texts, capped in number, never input values. */
export interface RawPageText {
  title: string;
  headings: string[];
  actions: string[];
  inputs: PageInput[];
}

function distinct(values: string[], limit: number): string[] {
  return [...new Set(values.filter(Boolean))].slice(0, limit);
}

/**
 * Identity-provider pages only. Titles and headings lose every digit (a number-match number can be a heading of its
 * own); control labels keep one- and two-digit runs ("Step 1 of 2").
 */
export function maskPageText(raw: RawPageText): PageText {
  return {
    title: maskText(raw.title, TITLE_CHARS, true),
    headings: distinct(raw.headings.map((t) => maskText(t, HEADING_CHARS, true)), MAX_HEADINGS),
    actions: distinct(raw.actions.map((t) => maskText(t, ACTION_CHARS)), MAX_ACTIONS),
    inputs: raw.inputs,
  };
}

/** Same page, same text: used to log only when something changed. */
export function pageSignature(text: PageText): string {
  return JSON.stringify([text.title, text.headings, text.actions, text.inputs]);
}

/** Runs inside the page. Returns raw (unmasked) text; the caller masks it before it goes anywhere. */
export const COLLECT_SOURCE = `(arg) => {
  const visible = (el) => {
    if (!el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return false;
    return el.getClientRects().length > 0;
  };
  const label = (el) => {
    const raw = el.tagName === "INPUT" ? (el.getAttribute("value") || "") : (el.innerText || el.textContent || "");
    return (raw || el.getAttribute("aria-label") || "").slice(0, 200);
  };
  const collect = (selectors, limit) => {
    const out = [];
    for (const el of Array.from(document.querySelectorAll(selectors.join(",")))) {
      if (out.length >= limit) break;
      if (visible(el)) out.push(label(el));
    }
    return out;
  };
  const inputs = Array.from(document.querySelectorAll("input"))
    .filter((el) => visible(el))
    .map((el) => ({ id: /^[A-Za-z0-9_-]{1,40}$/.test(el.id) ? el.id : "", type: (el.getAttribute("type") || "text").toLowerCase().slice(0, 20) }));
  return {
    title: (document.title || "").slice(0, 200),
    headings: collect(arg.headings, 12),
    actions: collect(arg.actions, 24),
    inputs,
  };
}`;
