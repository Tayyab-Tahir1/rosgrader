import type { RubricItem as FormItem, Rubric as ParsedForm, RubricUnit as FormUnit } from "@/lib/google/form-types";
import { answerValue, type WeightMap, weightFor } from "@/lib/google/weights";
import { downloadImage, type FetchLike, type FormsApiForm, formImages, getForm, type TokenSource } from "./forms-api";
import { type FieldRole, type Item, type Media, normKey, type Rubric, type Section, unitsOf, withDerivedKeys } from "./model";

/**
 * Google Form → Rubric v2 draft. Structure comes from S2's public-form parser, option points from the
 * Numeric tab weights (S2 `readWeights`), images from the Google Forms API (downloaded into media storage
 * at import time, because `contentUri`s expire).
 *
 * Import default for points (the verified Numeric-tab semantics, see S2 `scoreFromWeights`): an option's
 * value is its position — first = 1, last = 0, evenly spaced — and a positive weight `w` earns `w × value`,
 * a negative weight costs `w × (1 − value)`. Native rubrics then store these as explicit per-option points.
 */

export interface MissingImage {
  /** `Media.id` inside the rubric. */
  mediaRef: string;
  itemTitle: string;
  /** `<public item id>:<n>:<google blob id>` — what "retry" matches on. */
  sourceRef: string;
}

export interface ImportResult {
  rubric: Rubric;
  missingImages: MissingImage[];
  warnings: string[];
}

export function optionPoints(weight: number | undefined, label: string, options: string[]): number {
  if (!weight) return 0;
  const value = answerValue(label, options);
  // Stored unrounded (e.g. −1/3): only totals are rounded, with the same rule as S2's scoreFromWeights.
  return (weight > 0 ? weight * value : weight * (1 - value)) || 0;
}

function roleFor(item: FormItem): FieldRole | undefined {
  const t = item.title.toLowerCase();
  if (item.kind === "paragraph") {
    if (/teacher/.test(t)) return "teacher_comment";
    if (/comment/.test(t) && /student/.test(t)) return "student_comment";
    return undefined;
  }
  if (item.kind !== "short_text" && item.kind !== "dropdown") return undefined;
  if (/student grading|your student code|^grader\b/.test(t)) return "grader_code";
  if (/student to grade|student number|^student\b/.test(t)) return "student_code";
  return undefined;
}

function mediaFor(item: FormItem, alt: string): Media[] {
  return item.images.map((img, k) => ({
    id: `m-${item.id}-${k}`,
    kind: "image" as const,
    mediaId: null,
    alt,
    sourceRef: `${item.id}:${k}:${img.id}`,
  }));
}

function convertItem(item: FormItem, weights: WeightMap | undefined, warnings: string[]): Item | null {
  const id = `i-${item.id}`;
  const description = item.description ?? undefined;
  const media = item.images.length > 0 ? mediaFor(item, item.title.trim() || "Reference image") : undefined;
  const base = { id, title: item.title, ...(description ? { description } : {}), ...(media ? { media } : {}) };
  const unit: FormUnit | undefined = item.units[0];
  const choicePoints = (u: FormUnit | undefined) => (label: string) => optionPoints(u ? weightFor(weights ?? new Map(), u.rowKey) : undefined, label, item.options);
  if (item.allowOther) warnings.push(`“${item.title}” allows a free-text “Other” answer — imported without it.`);

  switch (item.kind) {
    case "section":
      return null;
    case "text":
      return { ...base, type: "text_block" };
    case "image":
      return { ...base, type: "media_block" };
    case "grid":
    case "checkbox_grid": {
      if (item.kind === "checkbox_grid") warnings.push(`“${item.title}” is a tick-box grid — imported as one answer per row.`);
      const columns = item.options.map((label, i) => ({ id: `c-${i}`, label }));
      return {
        ...base,
        type: "grid",
        columns,
        rows: item.units.map((u) => ({
          id: `r-${u.entryId}`,
          label: u.row ?? "",
          key: u.rowKey,
          keyNorm: normKey(u.rowKey),
          required: u.required,
          points: Object.fromEntries(columns.map((c) => [c.id, choicePoints(u)(c.label)])),
        })),
      };
    }
    case "multiple_choice":
    case "scale":
    case "dropdown":
    case "checkbox": {
      const type = item.kind === "dropdown" ? "dropdown" : item.kind === "checkbox" ? "multi_choice" : "single_choice";
      const role = roleFor(item);
      if (type === "multi_choice" && unit && weightFor(weights ?? new Map(), unit.rowKey)) {
        warnings.push(`“${item.title}” is a tick-box question with a Numeric weight — set its option points by hand in the builder.`);
      }
      return {
        ...base,
        type,
        key: item.title,
        keyNorm: normKey(item.title),
        required: item.required,
        options: item.options.map((label, i) => {
          const img = item.optionImages[label];
          const media: Media[] | undefined = img
            ? [{ id: `m-${item.id}-o${i}`, kind: "image", mediaId: null, alt: label || "Option picture", sourceRef: `${item.id}:o${i}:${img.id}` }]
            : undefined;
          return { id: `o-${i}`, label, points: type === "multi_choice" ? 0 : choicePoints(unit)(label), ...(media ? { media } : {}) };
        }),
        ...(role ? { role } : {}),
      };
    }
    case "short_text":
    case "paragraph":
    case "date":
    case "time": {
      if (item.kind === "date" || item.kind === "time") warnings.push(`“${item.title}” is a ${item.kind} question — imported as short text.`);
      const role = roleFor(item);
      return {
        ...base,
        type: item.kind === "paragraph" ? "long_text" : "short_text",
        key: item.title,
        keyNorm: normKey(item.title),
        required: item.required,
        ...(role ? { role } : {}),
      };
    }
    default:
      warnings.push(`“${item.title}” has a question type the grading sheet does not support — skipped.`);
      return null;
  }
}

/** Convert a parsed public form (+ optional Numeric weights) into a draft rubric. Pure. */
export function rubricFromGoogleForm(form: ParsedForm, opts: { weights?: WeightMap } = {}): ImportResult {
  const warnings = [...form.warnings];
  const sections: Section[] = [];
  const bySection = new Map<number, FormItem[]>();
  for (const item of form.items) bySection.set(item.section, [...(bySection.get(item.section) ?? []), item]);
  for (const [index, items] of [...bySection.entries()].sort((a, b) => a[0] - b[0])) {
    const header = items.find((i) => i.kind === "section");
    const converted = items.flatMap((i) => {
      const out = convertItem(i, opts.weights, warnings);
      return out ? [out] : [];
    });
    sections.push({
      id: `s-${index}`,
      title: header?.title || (index === 0 ? "Grader and student" : `Section ${index + 1}`),
      ...(header?.description ? { description: header.description } : {}),
      ...(header && header.images.length > 0 ? { media: mediaFor(header, header.title || "Section image") } : {}),
      items: converted,
    });
  }
  const rubric = withDerivedKeys<Rubric>({
    id: "import",
    title: form.title || "Imported grading form",
    description: form.description ?? "",
    version: 1,
    status: "draft",
    source: "google_form",
    sourceRef: form.formId,
    sections,
  });
  // Keys must equal the responses-sheet headers exactly; the derivation is the same, so this only fires on a parser change.
  const expected = new Set(form.units.map((u) => u.rowKey));
  for (const unit of unitsOf(rubric)) {
    if (!expected.has(unit.key)) warnings.push(`Answer key “${unit.key}” does not match any sheet column.`);
  }
  if (opts.weights) {
    const known = new Set(form.units.map((u) => normKey(u.rowKey)));
    const unused = [...opts.weights.keys()].filter((k) => !known.has(k) && !/^(timestamp|email address|total|score)/i.test(k));
    if (unused.length > 0) warnings.push(`${unused.length} weight column(s) match no question: ${unused.slice(0, 3).join(" · ")}`);
  }
  return { rubric, missingImages: missingImagesOf(rubric), warnings };
}

export function missingImagesOf(rubric: Rubric): MissingImage[] {
  const out: MissingImage[] = [];
  for (const section of rubric.sections) {
    for (const m of section.media ?? []) if (!m.mediaId && m.sourceRef) out.push({ mediaRef: m.id, itemTitle: section.title, sourceRef: m.sourceRef });
    for (const item of section.items) {
      for (const m of item.media ?? []) if (!m.mediaId && m.sourceRef) out.push({ mediaRef: m.id, itemTitle: item.title, sourceRef: m.sourceRef });
      if (item.type === "single_choice" || item.type === "multi_choice" || item.type === "dropdown") {
        for (const o of item.options) {
          for (const m of o.media ?? []) if (!m.mediaId && m.sourceRef) out.push({ mediaRef: m.id, itemTitle: `${item.title} · ${o.label}`, sourceRef: m.sourceRef });
        }
      }
    }
  }
  return out;
}

export interface ImageDeps {
  fetchImpl?: FetchLike;
  /** Store downloaded bytes as media (admin, deduplicated) and return the media id. */
  storeImage: (bytes: Uint8Array, name: string) => string;
}

/**
 * Fill every missing image of a draft from the Forms API form: match items by id (the API's hex `itemId`
 * is the public item id in hex), falling back to title + order; download each `contentUri` immediately.
 * Images that fail stay missing (with a warning) so the admin can retry.
 */
export async function attachFormImages(rubric: Rubric, apiForm: FormsApiForm, deps: ImageDeps): Promise<ImportResult & { attached: number }> {
  const warnings: string[] = [];
  const images = formImages(apiForm);
  const slot = (img: { itemId: string; option: string | null }) => `${img.itemId.toLowerCase()}|${img.option ?? ""}`;
  const bySlot = new Map(images.map((img) => [slot(img), img]));
  const byTitle = new Map<string, typeof images>();
  for (const img of images) {
    const k = `${normKey(img.title)}|${img.option ?? ""}`;
    byTitle.set(k, [...(byTitle.get(k) ?? []), img]);
  }
  const used = new Set<(typeof images)[number]>();
  let attached = 0;

  const resolve = async (m: Media, title: string, option: string | null = null): Promise<Media> => {
    if (m.mediaId || !m.sourceRef) return m;
    const [publicId] = m.sourceRef.split(":");
    const hex = /^\d+$/.test(publicId) ? Number(publicId).toString(16).padStart(8, "0") : "";
    let img = bySlot.get(slot({ itemId: hex, option }));
    if (!img || used.has(img)) img = (byTitle.get(`${normKey(title)}|${option ?? ""}`) ?? []).find((i) => !used.has(i));
    const label = option === null ? title : `${title} · ${option}`;
    if (!img) {
      warnings.push(`No image found in the Forms API for “${label}”.`);
      return m;
    }
    used.add(img);
    try {
      const bytes = await downloadImage(img.contentUri, deps.fetchImpl);
      const mediaId = deps.storeImage(bytes, label.slice(0, 80) || "form image");
      attached += 1;
      return { ...m, mediaId, alt: img.altText.trim() || m.alt };
    } catch (err) {
      warnings.push(`Image for “${label}” could not be downloaded: ${err instanceof Error ? err.message : String(err)}`);
      return m;
    }
  };

  const sections: Section[] = [];
  for (const section of rubric.sections) {
    const media = section.media ? await Promise.all(section.media.map((m) => resolve(m, section.title))) : undefined;
    const items: Item[] = [];
    for (const item of section.items) {
      let next: Item = item.media ? { ...item, media: await Promise.all(item.media.map((m) => resolve(m, item.title))) } : item;
      if (next.type === "single_choice" || next.type === "multi_choice" || next.type === "dropdown") {
        const options = [];
        for (const o of next.options) {
          options.push(o.media ? { ...o, media: await Promise.all(o.media.map((m) => resolve(m, item.title, o.label))) } : o);
        }
        next = { ...next, options };
      }
      items.push(next);
    }
    sections.push({ ...section, ...(media ? { media } : {}), items });
  }
  const next = { ...rubric, sections };
  return { rubric: next, missingImages: missingImagesOf(next), warnings, attached };
}

export interface ImportDeps extends ImageDeps {
  fetchForm: (url: string) => Promise<ParsedForm>;
  /** Numeric-tab weights of a responses sheet; omit when no service account is configured. */
  readWeights?: (sheetId: string) => Promise<WeightMap>;
  /** Forms API credentials; null/undefined → import without images ("missing images"). */
  formsAuth?: TokenSource | null;
}

export interface ImportInput {
  formUrl: string;
  responsesSheetId?: string;
  editFormId?: string;
}

/** The whole import: public structure, weights and images, each step degrading to warnings. */
export async function importGoogleForm(input: ImportInput, deps: ImportDeps): Promise<ImportResult & { formId: string; weightsApplied: boolean; attached: number }> {
  const form = await deps.fetchForm(input.formUrl);
  const warnings: string[] = [];
  let weights: WeightMap | undefined;
  if (input.responsesSheetId) {
    if (!deps.readWeights) warnings.push("No Google service account is configured — imported without points (all options worth 0).");
    else {
      try {
        weights = await deps.readWeights(input.responsesSheetId);
      } catch (err) {
        warnings.push(`Weights could not be read: ${err instanceof Error ? err.message : String(err)} — imported without points.`);
      }
    }
  }
  const base = rubricFromGoogleForm(form, { weights });
  let result: ImportResult & { attached: number } = { ...base, warnings: [...warnings, ...base.warnings], attached: 0 };
  if (base.missingImages.length > 0) {
    const images = await fetchImages(result.rubric, form.formId, input.editFormId, deps);
    result = { ...images, warnings: [...result.warnings, ...images.warnings] };
  }
  return { ...result, formId: form.formId, weightsApplied: weights !== undefined && weights.size > 0 };
}

/** Download missing images for a draft ("retry" uses this too). */
export async function fetchImages(
  rubric: Rubric,
  publishedFormId: string,
  editFormId: string | undefined,
  deps: ImageDeps & { formsAuth?: TokenSource | null },
): Promise<ImportResult & { attached: number }> {
  const missing = missingImagesOf(rubric);
  if (missing.length === 0) return { rubric, missingImages: [], warnings: [], attached: 0 };
  if (!deps.formsAuth) {
    return { rubric, missingImages: missing, warnings: [`${missing.length} image(s) not imported: no Google service account is configured.`], attached: 0 };
  }
  if (!editFormId) {
    return { rubric, missingImages: missing, warnings: [`${missing.length} image(s) not imported: add the form's edit link to fetch them.`], attached: 0 };
  }
  if (!publishedFormId.trim()) {
    return { rubric, missingImages: missing, warnings: ["The published form id is unknown, so the edit link can't be checked against it — images not imported."], attached: 0 };
  }
  try {
    const apiForm = await getForm(editFormId, deps.formsAuth, deps.fetchImpl);
    if (!apiForm.responderUri || !apiForm.responderUri.includes(publishedFormId)) {
      return { rubric, missingImages: missing, warnings: ["The edit link belongs to a different form than the published link — images not imported."], attached: 0 };
    }
    return await attachFormImages(rubric, apiForm, deps);
  } catch (err) {
    return { rubric, missingImages: missing, warnings: [`Images not imported: ${err instanceof Error ? err.message : String(err)}`], attached: 0 };
  }
}
