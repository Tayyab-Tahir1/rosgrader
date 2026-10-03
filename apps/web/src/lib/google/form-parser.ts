import { z } from "zod";
import type { ItemKind, Rubric, RubricImage, RubricItem, RubricUnit } from "./form-types";

export * from "./form-types";

export class FormParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FormParseError";
  }
}

export class FormNotPublicError extends FormParseError {
  constructor() {
    super("The form did not return its public structure (it may require sign-in or be closed)");
    this.name = "FormNotPublicError";
  }
}

/** Collapse whitespace like the checker's `norm_ws`; use this to compare rowKeys with Sheets headers. */
export function normKey(s: string): string {
  return s.split(/\s+/).filter(Boolean).join(" ");
}

const rawSchema = z.array(z.unknown()).refine((d) => Array.isArray(d[1]), "missing form body");
const bodySchema = z.array(z.unknown()).refine((b) => Array.isArray(b[1]), "missing item list");

type Raw = unknown[];
const arr = (v: unknown): Raw | null => (Array.isArray(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" ? v : null);

function parseImage(v: unknown): RubricImage | null {
  const a = arr(v);
  const id = a && str(a[0]);
  if (!a || !id) return null;
  const dims = arr(a[2]);
  return {
    id,
    width: dims ? num(dims[0]) : null,
    height: dims ? num(dims[1]) : null,
    url: /^https?:\/\//.test(id) ? id : null,
  };
}

interface ParsedOptions {
  options: string[];
  allowOther: boolean;
  images: Record<string, RubricImage>;
}

function parseOptions(v: unknown): ParsedOptions {
  const out: ParsedOptions = { options: [], allowOther: false, images: {} };
  for (const entry of arr(v) ?? []) {
    const o = arr(entry);
    if (!o) continue;
    const label = str(o[0]) ?? "";
    if (o[4] === 1) {
      out.allowOther = true;
      if (label === "") continue;
    }
    out.options.push(label);
    const img = parseImage(o[5]);
    if (img) out.images[label] = img;
  }
  return out;
}

const KIND_BY_TYPE: Record<number, ItemKind> = {
  0: "short_text",
  1: "paragraph",
  2: "multiple_choice",
  3: "dropdown",
  4: "checkbox",
  5: "scale",
  6: "text",
  7: "grid",
  8: "section",
  9: "date",
  10: "time",
  11: "image",
};

const ANSWERABLE: ReadonlySet<ItemKind> = new Set([
  "short_text",
  "paragraph",
  "multiple_choice",
  "dropdown",
  "checkbox",
  "scale",
  "grid",
  "checkbox_grid",
  "date",
  "time",
]);

function parseItem(raw: Raw, section: number, warnings: string[]): RubricItem | null {
  const id = num(raw[0]);
  const type = num(raw[3]);
  if (id === null || type === null) return null;
  const title = str(raw[1]) ?? "";
  const questions = (arr(raw[4]) ?? []).map(arr).filter((q): q is Raw => q !== null);

  let kind: ItemKind = KIND_BY_TYPE[type] ?? "unsupported";
  if (kind === "unsupported") warnings.push(`Item "${title}" has unsupported type ${type}; skipped as non-answerable`);
  if (kind === "grid" && questions.some((q) => arr(q[11])?.[0] === 1)) kind = "checkbox_grid";

  const item: RubricItem = {
    id,
    kind,
    title,
    description: str(raw[2]),
    section,
    answerable: ANSWERABLE.has(kind) && questions.length > 0,
    required: questions.length > 0 && questions.every((q) => q[2] === 1),
    options: [],
    allowOther: false,
    rows: [],
    units: [],
    images: [],
    optionImages: {},
    scale: null,
  };

  if (kind === "image") {
    const img = parseImage(raw[6]);
    if (img) item.images.push(img);
  }
  for (const img of arr(raw[9]) ?? []) {
    const parsed = parseImage(img);
    if (parsed) item.images.push(parsed);
  }
  if (!item.answerable) return item;

  const unitsOf = (q: Raw, options: string[], row: string | null): RubricUnit => ({
    rowKey: row === null ? title : `${title} [${row}]`,
    entryId: num(q[0]) ?? id,
    row,
    required: q[2] === 1,
    options,
  });

  if (kind === "grid" || kind === "checkbox_grid") {
    for (const q of questions) {
      const parsed = parseOptions(q[1]);
      const row = str(arr(q[3])?.[0]) ?? "";
      item.rows.push(row);
      item.units.push(unitsOf(q, parsed.options, row));
      if (item.options.length === 0) item.options = parsed.options;
    }
  } else {
    const q = questions[0];
    const parsed = parseOptions(q[1]);
    item.options = parsed.options;
    item.allowOther = parsed.allowOther;
    item.optionImages = parsed.images;
    if (kind === "scale") {
      const labels = arr(q[3]);
      const values = parsed.options.map(Number).filter(Number.isFinite);
      item.scale = {
        min: values.length ? Math.min(...values) : 1,
        max: values.length ? Math.max(...values) : parsed.options.length,
        lowLabel: (labels && str(labels[0])) || null,
        highLabel: (labels && str(labels[1])) || null,
      };
    }
    item.units.push(unitsOf(q, parsed.options, null));
  }
  return item;
}

/**
 * Turn the `FB_PUBLIC_LOAD_DATA_` array of a Google Form into a typed rubric. Pure and total:
 * malformed input raises `FormParseError`; unexpected-but-harmless things become `warnings`.
 */
export function parseForm(data: unknown, formIdHint?: string): Rubric {
  const top = rawSchema.safeParse(data);
  if (!top.success) throw new FormParseError(`Not a Google Form payload: ${top.error.issues[0]?.message}`);
  const body = bodySchema.safeParse(top.data[1]);
  if (!body.success) throw new FormParseError(`Not a Google Form payload: ${body.error.issues[0]?.message}`);

  const warnings: string[] = [];
  const items: RubricItem[] = [];
  let section = 0;
  for (const entry of arr(body.data[1]) ?? []) {
    const raw = arr(entry);
    if (!raw) continue;
    if (num(raw[3]) === 8 && items.length > 0) section += 1;
    const item = parseItem(raw, section, warnings);
    if (item) items.push(item);
  }

  const units = items.flatMap((i) => i.units);
  const seen = new Set<string>();
  for (const u of units) {
    const k = normKey(u.rowKey);
    if (seen.has(k)) warnings.push(`Duplicate answer key: "${k}"`);
    seen.add(k);
  }

  const idFromData = str(top.data[14])?.replace(/^e\//, "") ?? null;
  return {
    formId: idFromData ?? formIdHint ?? "",
    title: str(body.data[8]) ?? str(top.data[3]) ?? "",
    description: str(body.data[0]),
    items,
    units,
    warnings,
  };
}

const LOAD_DATA = /FB_PUBLIC_LOAD_DATA_\s*=\s*([\s\S]*?);\s*<\/script>/;

/** Extract and JSON-parse `FB_PUBLIC_LOAD_DATA_` from a viewform HTML page. */
export function extractLoadData(html: string): unknown {
  const m = LOAD_DATA.exec(html);
  if (!m) throw new FormNotPublicError();
  try {
    return JSON.parse(m[1]);
  } catch {
    throw new FormParseError("FB_PUBLIC_LOAD_DATA_ is not valid JSON");
  }
}

const FORM_ID = /^[A-Za-z0-9_-]{20,}$/;

/**
 * Accepts `…/forms/d/e/<id>/viewform`, `…/forms/d/<id>/…`, `forms.gle/<short>` and prettyform wrappers
 * `…/form/vf/<id>`; always resolves to a `docs.google.com` viewform URL so we never fetch arbitrary hosts.
 */
export function normalizeFormUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new FormParseError("Not a URL");
  }
  if (url.protocol !== "https:") throw new FormParseError("Form URLs must be https");
  const wrapper = /\/form\/vf\/([A-Za-z0-9_-]+)/.exec(url.pathname);
  if (wrapper && FORM_ID.test(wrapper[1])) {
    return `https://docs.google.com/forms/d/e/${wrapper[1]}/viewform`;
  }
  if (url.hostname === "docs.google.com") {
    const pub = /^\/forms\/(?:u\/\d+\/)?d\/e\/([A-Za-z0-9_-]+)/.exec(url.pathname);
    if (pub) return `https://docs.google.com/forms/d/e/${pub[1]}/viewform`;
    throw new FormParseError("Only published forms (…/forms/d/e/<id>/viewform) can be read without sign-in");
  }
  if (url.hostname === "forms.gle") {
    if (url.port || url.username || url.password) throw new FormParseError("Form links can't carry a port or a user name");
    return `https://forms.gle${url.pathname}`;
  }
  throw new FormParseError("Unsupported form URL host");
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const FETCH_TIMEOUT_MS = 30_000;
/** A viewform page is a few hundred KB; anything far larger is not a form. */
const MAX_FORM_BYTES = 5 * 1024 * 1024;

async function readBody(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) throw new FormParseError("The form page is too large");
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new FormParseError("The form page is too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const MAX_REDIRECTS = 5;
const FORM_HOSTS = new Set(["docs.google.com", "forms.gle"]);

/**
 * A hop may be requested only on https, the default port, without user info, and on a Google Forms host. A hop to
 * another Google host is the sign-in wall ("not public"); anything else is refused before it is requested.
 */
function assertHop(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol === "https:" && !url.port && !url.username && !url.password && FORM_HOSTS.has(url.hostname)) return url;
  if (url.protocol === "https:" && !url.port && url.hostname.endsWith(".google.com")) throw new FormNotPublicError();
  throw new FormParseError("The form link redirected outside Google Forms");
}

/**
 * Request a form page, following redirects by hand: every hop is checked before it is requested (no http,
 * loopback, other hosts or ports), at most 5 hops, and the final page must come from docs.google.com — checked
 * before its status, so nothing about another host ever reaches a message.
 */
async function requestForm(target: string, fetchImpl: FetchLike, signal: AbortSignal): Promise<{ res: Response; url: string }> {
  let current = target;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertHop(current);
    const res = await fetchImpl(current, { headers: { "accept-language": "en" }, redirect: "manual", signal });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel();
      if (!location) throw new FormParseError("The form link redirected without a location");
      current = new URL(location, current).toString();
      continue;
    }
    const final = res.url || current;
    if (new URL(final).hostname !== "docs.google.com") {
      await res.body?.cancel();
      throw new FormNotPublicError();
    }
    return { res, url: final };
  }
  throw new FormParseError("Too many redirects reading the form");
}

/** Download a public form and parse its structure. `fetchImpl` is injectable for tests. */
export async function fetchForm(
  url: string,
  fetchImpl: FetchLike = (i, init) => fetch(i, init),
  opts: { timeoutMs?: number; maxBytes?: number } = {},
): Promise<Rubric> {
  const target = normalizeFormUrl(url);
  const signal = AbortSignal.timeout(opts.timeoutMs ?? FETCH_TIMEOUT_MS);
  let final: string;
  let text: string;
  try {
    const { res, url: finalUrl } = await requestForm(target, fetchImpl, signal);
    final = finalUrl;
    if (!res.ok) throw new FormParseError(`Form request failed with HTTP ${res.status}`);
    text = await readBody(res, opts.maxBytes ?? MAX_FORM_BYTES);
  } catch (error) {
    if (error instanceof FormParseError) throw error;
    if (signal.aborted) throw new FormParseError("Google Forms did not answer in time");
    throw new FormParseError("Google Forms could not be reached");
  }
  const data = extractLoadData(text);
  const hint = /\/d\/e\/([^/]+)\//.exec(final)?.[1];
  return parseForm(data, hint);
}
