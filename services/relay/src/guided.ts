import type { ElementHandle, Locator, Page } from "playwright-core";
import { MS } from "./selectors";
import { maskText } from "./pagetext";

/**
 * Guided fallback: when Microsoft shows a page the selector table does not know, the user sees what the relay sees
 * (a screenshot with password boxes painted over, masked texts, a numbered list of controls) and can click a button
 * or link or fill a field. The client only ever names a control by its number in the current step; the relay
 * re-finds the element itself, so no selector or URL comes from the client. Password fields are never offered.
 */

export type ControlKind = "button" | "link" | "text" | "tel" | "number" | "checkbox";

export interface GuidedControl {
  /** Index into the current step's control list; meaningless once the page changes. */
  handle: number;
  /** Masked like every other text that leaves the page. */
  label: string;
  kind: ControlKind;
}

export interface GuidedStep {
  /** Changes with every new page; actions name the step they were made on. */
  id: number;
  title: string;
  headings: string[];
  actions: string[];
  controls: GuidedControl[];
  /** Base64 PNG of the viewport, or null when the reader already has this step. Memory only. */
  screenshot: string | null;
}

export interface GuidedAction {
  step: number;
  handle: number;
  /** Text for a text, tel or number field (typed, then Enter). Absent for buttons, links and checkboxes. */
  value?: string;
}

export const MAX_CONTROLS = 30;
export const MAX_VALUE_CHARS = 200;
const LABEL_CHARS = 60;
const MAX_PNG_BYTES = 3 * 1024 * 1024;
const TEXT_KINDS: readonly ControlKind[] = ["text", "tel", "number"];

export const isTextKind = (kind: ControlKind): boolean => TEXT_KINDS.includes(kind);

/** A control as the page-side finder sees it: the label is raw and stays in relay memory (for re-finding only). */
export interface FoundControl {
  kind: ControlKind;
  label: string;
}

/**
 * Plain JavaScript run inside the page (see detect.ts for why it is a string). With `index` undefined it lists the
 * actionable controls in document order; with an index it returns the element at that position.
 * Skipped: invisible or disabled elements, password/hidden/file inputs, and links that are not http(s) URLs on an
 * allow-listed origin (help centres, mailto:, javascript:).
 */
export const FIND_SOURCE = `(arg) => {
  const secret = (el) => {
    if (el.hasAttribute(arg.marker)) return true;
    const type = (el.getAttribute("type") || "text").toLowerCase();
    const autocomplete = (el.getAttribute("autocomplete") || "").toLowerCase();
    return type === "password" || autocomplete.includes("password") || window.getComputedStyle(el).webkitTextSecurity !== "none";
  };
  const visible = (el) => {
    if (!el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return false;
    return el.getClientRects().length > 0;
  };
  const text = (el) => (el.innerText || el.textContent || "").trim();
  const labelOf = (el) => {
    if (el.tagName === "INPUT") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (["submit", "button", "image"].includes(type)) return el.getAttribute("value") || el.getAttribute("aria-label") || "";
      const own = el.labels && el.labels[0] ? text(el.labels[0]) : "";
      return el.getAttribute("aria-label") || own || el.getAttribute("placeholder") || el.getAttribute("title") || "";
    }
    return text(el) || el.getAttribute("aria-label") || el.getAttribute("title") || "";
  };
  const linkAllowed = (el) => {
    try {
      const url = new URL(el.getAttribute("href") || "", document.baseURI);
      return (url.protocol === "http:" || url.protocol === "https:") && arg.origins.includes(url.origin);
    } catch (error) {
      return false;
    }
  };
  const kindOf = (el) => {
    const tag = el.tagName;
    if (tag === "A") return linkAllowed(el) ? "link" : null;
    if (tag === "BUTTON" || el.getAttribute("role") === "button") return "button";
    if (tag !== "INPUT") return null;
    if (el.disabled || el.readOnly || secret(el)) return null;
    const type = (el.getAttribute("type") || "text").toLowerCase();
    if (["submit", "button", "image"].includes(type)) return "button";
    if (type === "checkbox" || type === "radio") return "checkbox";
    if (type === "tel") return "tel";
    if (type === "number") return "number";
    if (["text", "email", "search", "url"].includes(type)) return "text";
    return null;
  };
  const found = [];
  for (const el of Array.from(document.querySelectorAll("a[href], button, [role=button], input"))) {
    if (found.length >= arg.max) break;
    if (!visible(el) || (el.tagName === "BUTTON" && el.disabled)) continue;
    if (found.some((f) => f.el.contains(el))) continue;
    const kind = kindOf(el);
    if (kind) found.push({ el, kind, label: labelOf(el).slice(0, 300) });
  }
  const list = found.map((f) => ({ kind: f.kind, label: f.label }));
  if (arg.index === undefined) return list;
  // The element is handed out only if the page still lists exactly what the user was shown.
  if (JSON.stringify(list) !== JSON.stringify(arg.expected)) return null;
  return found[arg.index] ? found[arg.index].el : null;
}`;

function findArg(origins: readonly string[], index?: number, expected?: readonly FoundControl[]): string {
  return JSON.stringify({ origins, max: MAX_CONTROLS, index, expected, marker: PASSWORD_BOX_ATTR });
}

export async function findControls(page: Page, origins: readonly string[]): Promise<FoundControl[]> {
  return page.evaluate<FoundControl[]>(`(${FIND_SOURCE})(${findArg(origins)})`);
}

/**
 * The element behind a handle, re-found and checked in one page-side step: null unless the page still lists exactly
 * the controls the user was shown (`expected`), so a page that changed in between cannot redirect the action.
 */
export async function resolveControl(page: Page, origins: readonly string[], index: number, expected: readonly FoundControl[]): Promise<ElementHandle | null> {
  const handle = await page.evaluateHandle(`(${FIND_SOURCE})(${findArg(origins, index, expected)})`);
  return handle.asElement();
}

export function toGuidedControls(found: readonly FoundControl[]): GuidedControl[] {
  return found.map((control, handle) => ({ handle, kind: control.kind, label: maskText(control.label, LABEL_CHARS) }));
}

/** Set on the box the driver typed the password into: it stays masked (and unlisted) whatever its type becomes. */
export const PASSWORD_BOX_ATTR = "data-rg-pw";

const MASK_SELECTORS = [
  'input[type="password"]',
  'input[autocomplete*="password" i]',
  `[${PASSWORD_BOX_ATTR}]`,
  ...MS.passwordInput,
] as const;

export async function markPasswordBox(box: Locator): Promise<void> {
  await box.evaluate((el, attr) => el.setAttribute(attr, "1"), PASSWORD_BOX_ATTR);
}

/**
 * Runs in every frame before the page's own scripts: shadow roots are always created open (so selectors can see
 * inside them), and an input that was ever type=password is marked, so a "show password" toggle cannot unmask it.
 */
export const PAGE_GUARD_SOURCE = `(() => {
  const attr = ${JSON.stringify(PASSWORD_BOX_ATTR)};
  const native = Element.prototype.attachShadow;
  const watch = (root) => {
    new MutationObserver((records) => {
      for (const r of records) if (r.oldValue && r.oldValue.toLowerCase() === "password") r.target.setAttribute(attr, "1");
    }).observe(root, { attributes: true, attributeFilter: ["type"], attributeOldValue: true, subtree: true });
  };
  Element.prototype.attachShadow = function (init) {
    const root = native.call(this, Object.assign({}, init, { mode: "open" }));
    watch(root);
    return root;
  };
  watch(document);
})();`;

/** Inputs whose text is drawn as dots (-webkit-text-security) are marked at capture time. */
const MARK_TEXT_SECURITY = `(() => {
  const walk = (root) => {
    for (const el of Array.from(root.querySelectorAll("*"))) {
      if (el.tagName === "INPUT" && window.getComputedStyle(el).webkitTextSecurity !== "none") el.setAttribute(${JSON.stringify(PASSWORD_BOX_ATTR)}, "1");
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
})()`;

/** True when a frame other than the main one holds an input: its pixels cannot be painted over, so it is not shown. */
export async function subframeHasInput(page: Page): Promise<boolean> {
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    if ((await frame.locator("input").count().catch(() => 0)) > 0) return true;
  }
  return false;
}

/** Viewport PNG (the context's viewport is 1280 px wide) with every password-like input painted over. */
export async function screenshotBase64(page: Page): Promise<string | null> {
  try {
    await page.evaluate(MARK_TEXT_SECURITY).catch(() => undefined);
    const png = await page.screenshot({
      type: "png",
      mask: [page.locator(MASK_SELECTORS.join(", "))],
      maskColor: "#6b7280",
      animations: "disabled",
      caret: "hide",
      timeout: 8000,
    });
    return png.length <= MAX_PNG_BYTES ? png.toString("base64") : null;
  } catch {
    return null;
  }
}
