import type { Page } from "playwright-core";
import { FIND_HEADING_SOURCE, FIND_NUMBER_SOURCE } from "./detect";
import { HEADING_SELECTORS, maskText } from "./pagetext";
import { MS, PAGE_RULES } from "./selectors";

/**
 * Verification methods the relay can pass on to the user (S16). Everything Microsoft offers on "Verify your identity"
 * is reduced to one of these types; passkeys, FIDO keys, Windows Hello and anything unknown are "other" and never
 * shown, because only the user's own device can answer them.
 */
export const METHOD_TYPES = ["push", "app_code", "sms", "call"] as const;
export type MethodType = (typeof METHOD_TYPES)[number];

export interface MethodOption {
  /** The option's `data-value` (a plain identifier), or `#<index>` for an option without one. */
  id: string;
  type: MethodType;
  /** Microsoft's visible text for the option, masked and capped. */
  label: string;
}

export const LABEL_CHARS = 80;
const PLAIN_ID = /^[A-Za-z0-9_-]{1,40}$/;

export function isMethodType(value: unknown): value is MethodType {
  return typeof value === "string" && (METHOD_TYPES as readonly string[]).includes(value);
}

/** Microsoft's `data-value` → method type. Unknown values are "other". */
export function methodTypeOf(dataValue: string): MethodType | "other" {
  for (const [type, values] of Object.entries(MS.proofTypes) as [MethodType, readonly string[]][]) {
    if (values.includes(dataValue)) return type;
  }
  return "other";
}

/** Labels that name a method only the user's own device can do, whatever its data-value says. */
const DEVICE_BOUND = /passkey|security key|windows hello|\bfido\b|face, fingerprint/i;

interface RawOption {
  dataValue: string;
  label: string;
}

/** Turns what the page offers into what the user may pick: relayable types only, masked labels. */
export function relayableOptions(raw: readonly RawOption[]): MethodOption[] {
  const out: MethodOption[] = [];
  raw.forEach((option, index) => {
    // An option without a plain data-value is never a known type, so in practice ids are always data-values; the
    // index form only keeps unknown options distinguishable (they are dropped below).
    const id = PLAIN_ID.test(option.dataValue) ? option.dataValue : `#${index}`;
    const type = methodTypeOf(option.dataValue);
    if (type === "other" || DEVICE_BOUND.test(option.label)) return;
    if (out.some((o) => o.id === id)) return;
    out.push({ id, type, label: maskText(option.label, LABEL_CHARS) });
  });
  return out;
}

/** Tag, id, role and data-value of an element: the only things the proof trace may record. */
export interface ElementShape {
  tag: string;
  id: string;
  role: string;
  dataValue?: string;
  classes?: string[];
}

export interface ProofList {
  options: RawOption[];
  /** Structure of the list and its options, for RELAY_TRACE_PROOFS. No text. */
  shape: { container: ElementShape | null; options: ElementShape[] };
}

/**
 * Runs inside the page: the visible options of the proof list. Only `data-value` is read as an attribute; labels are
 * the rendered text, masked by the caller before they go anywhere. Plain JavaScript for the reason given in detect.ts.
 */
const READ_PROOFS_SOURCE = `(arg) => {
  const visible = (el) => {
    if (!el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return false;
    return el.getClientRects().length > 0;
  };
  const plain = (value) => (/^[A-Za-z0-9_-]{1,40}$/.test(value || "") ? value : "");
  const shape = (el) => ({ tag: el.tagName.toLowerCase(), id: plain(el.id), role: plain(el.getAttribute("role")) });
  let container = null;
  for (const selector of arg.containers) {
    const el = document.querySelector(selector);
    if (el && visible(el)) { container = el; break; }
  }
  const root = container || document;
  const found = Array.from(root.querySelectorAll(arg.options)).filter(visible);
  const options = found.filter((el) => !found.some((other) => other !== el && other.contains(el)));
  return {
    options: options.map((el) => ({ dataValue: el.getAttribute("data-value") || "", label: (el.innerText || el.textContent || "").slice(0, 300) })),
    shape: {
      container: container ? shape(container) : null,
      options: options.slice(0, 20).map((el) => ({ ...shape(el), dataValue: plain(el.getAttribute("data-value")) })),
    },
  };
}`;

export async function readProofList(page: Page): Promise<ProofList> {
  const arg = { containers: MS.proofList, options: MS.proofOption.join(",") };
  return page.evaluate<ProofList>(`(${READ_PROOFS_SOURCE})(${JSON.stringify(arg)})`);
}

/** The option the driver picks by itself, if any: the remembered type when offered, the only option, or none. */
export function autoPick(options: readonly MethodOption[], preferred: MethodType | undefined): MethodOption | undefined {
  if (preferred) {
    const match = options.find((o) => o.type === preferred);
    if (match) return match;
  }
  return options.length === 1 ? options[0] : undefined;
}

/** "Other ways to sign in" on the passkey page. Text patterns are matched against the visible text of links and buttons. */
export const OTHER_WAY_TEXT = /other ways to sign in|sign in another way|i can['’]t use my passkey|use another method|use your password/i;
export const OTHER_WAY_CANDIDATES = 'a, button, [role="button"], [role="link"], input[type="button"], input[type="submit"]';

/** Structure of the controls that could be the other-way link, for RELAY_TRACE_PROOFS. No text. */
export async function otherWayShape(page: Page): Promise<ElementShape[]> {
  const source = `(selector) => Array.from(document.querySelectorAll(selector)).slice(0, 20).map((el) => {
    const plain = (value) => (/^[A-Za-z0-9_-]{1,40}$/.test(value || "") ? value : "");
    return { tag: el.tagName.toLowerCase(), id: plain(el.id), role: plain(el.getAttribute("role")) };
  })`;
  return page.evaluate<ElementShape[]>(`(${source})(${JSON.stringify(OTHER_WAY_CANDIDATES)})`);
}

/** The new UI's Back button on a passkey page without an other way (live 2026-10-02: seen as button#idBtn_Back). */
export const BACK_TEXT = /^\s*back\s*$/i;

/** What `approveShape` returns: structure only, never digits or text. */
export interface ApproveShape {
  /** The container the number is looked for in (MS.numberShape.container). */
  container: ElementShape | null;
  /** Elements that passed the number rules; detection reads a number only when there is exactly one. */
  candidates: ElementShape[];
  picked: ElementShape | null;
  /** The card's text asks for a number (MS.numberShape.cues). The text itself is never returned. */
  cue: boolean;
  otherWay: ElementShape[];
}

/**
 * For RELAY_TRACE_PROOFS on the new-UI "Approve sign in" page: tag, id, classes and role of the number candidates (the
 * same search as detection, never the digits), of the one picked, and of the "Sign in another way" control (never its
 * text), so the live check can confirm the selector.
 */
export async function approveShape(page: Page): Promise<ApproveShape> {
  const source = `(arg) => {
    const findNumber = ${FIND_NUMBER_SOURCE};
    const plain = (value) => (/^[A-Za-z0-9_-]{1,40}$/.test(value || "") ? value : "");
    const shape = (el) => ({
      tag: el.tagName.toLowerCase(),
      id: plain(el.id),
      role: plain(el.getAttribute("role")),
      classes: Array.from(el.classList).map(plain).filter(Boolean).slice(0, 5),
    });
    const other = new RegExp(arg.other, "i");
    // The same heading and card as detection.
    const heading = (${FIND_HEADING_SOURCE})(arg.headings, arg.sources);
    const found = findNumber(arg.shape, heading);
    const container = heading ? found.root : null;
    const candidates = found.candidates;
    const controls = Array.from(document.querySelectorAll(arg.candidates)).filter((el) => other.test(el.textContent || ""));
    return {
      container: container ? shape(container) : null,
      candidates: candidates.slice(0, 5).map(shape),
      picked: found.cue && candidates.length === 1 ? shape(candidates[0]) : null,
      cue: found.cue,
      otherWay: controls.slice(0, 5).map(shape),
    };
  }`;
  const sources = PAGE_RULES.filter((rule) => rule.numberByShape).flatMap((rule) => rule.heading ?? []);
  const arg = { shape: MS.numberShape, sources, headings: HEADING_SELECTORS.join(","), other: OTHER_WAY_TEXT.source, candidates: OTHER_WAY_CANDIDATES };
  return page.evaluate<ApproveShape>(`(${source})(${JSON.stringify(arg)})`);
}
