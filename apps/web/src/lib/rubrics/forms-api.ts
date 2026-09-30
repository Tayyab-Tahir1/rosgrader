import { z } from "zod";

/**
 * Minimal Google Forms API v1 client — only what the importer needs: the images of a form.
 *
 * `GET https://forms.googleapis.com/v1/forms/{formId}` (scope `https://www.googleapis.com/auth/forms.body.readonly`,
 * service account the forms are shared with). `formId` is the id from the form's *edit* URL
 * (`/forms/d/<id>/edit`), not the published `/forms/d/e/<id>` id. Fields relied on:
 *   - `formId`, `responderUri` (checked against the published form we parsed)
 *   - `items[].itemId` (hex; equal to the public FB_PUBLIC_LOAD_DATA_ item id in hex), `items[].title`
 *   - `items[].imageItem.image`                         — a standalone image item
 *   - `items[].questionItem.image`                      — image attached to a question
 *   - `items[].questionGroupItem.image`                 — image attached to a grid
 *   - `items[].questionItem.question.choiceQuestion.options[].{value,image}` — pictures on choice options
 *   - `Image.contentUri` (short-lived download URL — fetched immediately), `Image.altText`
 * Everything else is ignored (`looseObject`), so API additions never break the import.
 */

export const FORMS_API_ROOT = "https://forms.googleapis.com/v1/forms";
export const FORMS_SCOPE = "https://www.googleapis.com/auth/forms.body.readonly";

const imageSchema = z.looseObject({
  contentUri: z.string().optional(),
  altText: z.string().optional(),
});

const optionSchema = z.looseObject({ value: z.string().optional(), image: imageSchema.optional() });
const questionSchema = z.looseObject({
  choiceQuestion: z.looseObject({ options: z.array(optionSchema).optional().default([]) }).optional(),
});

const itemSchema = z.looseObject({
  itemId: z.string(),
  title: z.string().optional(),
  imageItem: z.looseObject({ image: imageSchema.optional() }).optional(),
  questionItem: z.looseObject({ image: imageSchema.optional(), question: questionSchema.optional() }).optional(),
  questionGroupItem: z.looseObject({ image: imageSchema.optional() }).optional(),
});

export const formsApiFormSchema = z.looseObject({
  formId: z.string(),
  responderUri: z.string().optional(),
  info: z.looseObject({ title: z.string().optional() }).optional(),
  items: z.array(itemSchema).optional().default([]),
});
export type FormsApiForm = z.infer<typeof formsApiFormSchema>;
export type FormsApiItem = z.infer<typeof itemSchema>;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TokenSource {
  getAccessToken(): Promise<string>;
}

export class FormsApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "FormsApiError";
  }
}

const EDIT_ID = /^[A-Za-z0-9_-]{20,}$/;

/** Accept an edit URL (`…/forms/d/<id>/edit`) or a bare id; refuse published (`/d/e/`) URLs. */
export function editFormId(input: string): string {
  const trimmed = input.trim();
  if (EDIT_ID.test(trimmed)) return trimmed;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new FormsApiError(400, "Paste the form's edit URL (…/forms/d/<id>/edit) or its id");
  }
  if (url.hostname !== "docs.google.com") throw new FormsApiError(400, "Not a Google Forms URL");
  if (/\/forms\/(?:u\/\d+\/)?d\/e\//.test(url.pathname)) {
    throw new FormsApiError(400, "That is the published link — images need the edit link (…/forms/d/<id>/edit)");
  }
  const m = /\/forms\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,})/.exec(url.pathname);
  if (!m) throw new FormsApiError(400, "Could not find a form id in that URL");
  return m[1];
}

export async function getForm(formId: string, auth: TokenSource, fetchImpl: FetchLike = (i, init) => fetch(i, init)): Promise<FormsApiForm> {
  if (!EDIT_ID.test(formId)) throw new FormsApiError(400, "Invalid form id");
  const token = await auth.getAccessToken();
  const res = await fetchImpl(`${FORMS_API_ROOT}/${encodeURIComponent(formId)}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const hint = res.status === 403 || res.status === 404 ? " — share the form (or its folder) with the service account" : "";
    throw new FormsApiError(res.status, `Google Forms API request failed with HTTP ${res.status}${hint}`);
  }
  const parsed = formsApiFormSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new FormsApiError(502, `Unexpected Forms API payload: ${parsed.error.issues[0]?.message}`);
  return parsed.data;
}

export interface FormImage {
  itemId: string;
  /** Position of the item in the API's item list. */
  index: number;
  title: string;
  /** The choice option the picture belongs to; null for item-level images. */
  option: string | null;
  contentUri: string;
  altText: string;
}

/** Every image (standalone image items, question and grid images, option pictures), in form order. */
export function formImages(form: FormsApiForm): FormImage[] {
  return form.items.flatMap((item, index) => {
    const out: FormImage[] = [];
    const base = { itemId: item.itemId, index, title: item.title ?? "" };
    const image = item.imageItem?.image ?? item.questionItem?.image ?? item.questionGroupItem?.image;
    if (image?.contentUri) out.push({ ...base, option: null, contentUri: image.contentUri, altText: image.altText ?? "" });
    for (const o of item.questionItem?.question?.choiceQuestion?.options ?? []) {
      if (o.image?.contentUri) out.push({ ...base, option: o.value ?? "", contentUri: o.image.contentUri, altText: o.image.altText ?? "" });
    }
    return out;
  });
}

/**
 * Image download URLs must be Google's user-content CDN over https — the only host the Forms API hands out
 * for `Image.contentUri` (`lh*.googleusercontent.com`, `lh7-rt.googleusercontent.com`). Other Google
 * properties (sites, script, docs, redirectors) are refused: they can serve user-controlled content.
 */
export function isGoogleContentUrl(uri: string): boolean {
  try {
    const url = new URL(uri);
    return url.protocol === "https:" && url.hostname.endsWith(".googleusercontent.com") && url.port === "";
  } catch {
    return false;
  }
}

export const IMAGE_DOWNLOAD_MAX = 10 * 1024 * 1024;

const MAX_REDIRECTS = 3;

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw new FormsApiError(413, "Image larger than 10 MB");
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Download a short-lived contentUri right away. Redirects are followed by hand so every hop is checked
 * against the Google allowlist before it is requested; the body is read with a hard 10 MB cap.
 */
export async function downloadImage(uri: string, fetchImpl: FetchLike = (i, init) => fetch(i, init)): Promise<Uint8Array> {
  let url = uri;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isGoogleContentUrl(url)) throw new FormsApiError(400, "Refusing to download an image from a non-Google host");
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(30_000), redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new FormsApiError(502, "Image redirect without a location");
      url = new URL(location, url).toString();
      continue;
    }
    if (!res.ok) throw new FormsApiError(res.status, `Image download failed with HTTP ${res.status}`);
    const declared = Number(res.headers.get("content-length") ?? "NaN");
    if (Number.isFinite(declared) && declared > IMAGE_DOWNLOAD_MAX) throw new FormsApiError(413, "Image larger than 10 MB");
    return readCapped(res, IMAGE_DOWNLOAD_MAX);
  }
  throw new FormsApiError(508, "Too many redirects downloading an image");
}

/** Service-account token for the Forms API from the JSON key named by `GOOGLE_SA_JSON` (same key as Sheets). */
export async function formsAuthFromEnv(keyFile: string | undefined = process.env.GOOGLE_SA_JSON): Promise<TokenSource | null> {
  if (!keyFile) return null;
  const { JWT } = await import("google-auth-library");
  const client = new JWT({ keyFile, scopes: [FORMS_SCOPE] });
  return {
    async getAccessToken() {
      const { token } = await client.getAccessToken();
      if (!token) throw new FormsApiError(401, "Could not obtain a Google access token");
      return token;
    },
  };
}
