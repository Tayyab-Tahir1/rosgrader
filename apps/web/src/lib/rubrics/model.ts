import { z } from "zod";

/**
 * Rubric model v2 — the native grading sheet (PLAN §3 "Grading sheets become native").
 *
 * A rubric is a list of sections, each a list of items. Every answerable unit (a grid row, or a whole
 * non-grid question) has a stable `key` with the same convention as the checker's `row_key` and the
 * responses-sheet header — `"<item title> [<row>]"` for grid rows, `"<item title>"` otherwise — and a
 * `keyNorm` (whitespace collapsed, like the checker's `row_key_norm`). Answers are keyed by `key` and always
 * use the rubric's own option labels. Options carry explicit points: positive earns, negative is a penalty.
 */

export const RUBRIC_STATUSES = ["draft", "published", "frozen"] as const;
export type RubricStatus = (typeof RUBRIC_STATUSES)[number];

export const RUBRIC_SOURCES = ["google_form", "native"] as const;
export type RubricSource = (typeof RUBRIC_SOURCES)[number];

export const MEDIA_KINDS = ["image", "video"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/**
 * Roles a question can play: identity fields (filled by the review workspace itself — a short text in most
 * forms, a dropdown in Task 3.2) and the two comment fields.
 */
export const FIELD_ROLES = ["student_comment", "teacher_comment", "grader_code", "student_code"] as const;
export type FieldRole = (typeof FIELD_ROLES)[number];

const id = z.string().min(1).max(64);
const title = z.string().max(2000);
/** Points per option are bounded to ±POINTS_LIMIT; the builder's points input clamps to the same constant. */
export const POINTS_LIMIT = 1000;
const points = z.number().finite().min(-POINTS_LIMIT).max(POINTS_LIMIT);

export const mediaSchema = z.object({
  id,
  kind: z.enum(MEDIA_KINDS),
  /** Content id in media storage (sha256 hex); null while an imported image is still missing. */
  mediaId: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  alt: z.string().max(500),
  caption: z.string().max(500).optional(),
  /** Where an imported image came from (e.g. the Google blob id), for "retry missing images". */
  sourceRef: z.string().max(500).optional(),
});
export type Media = z.infer<typeof mediaSchema>;

/**
 * S51: labels an option had before its wording was fixed in place ("Fix wording"); the checker's suggestions may still
 * use one, and are matched to the option through it.
 */
const formerLabels = z.array(z.string().max(500)).max(20).optional();

export const optionSchema = z.object({
  id,
  label: z.string().max(500),
  formerLabels,
  points,
  /** A reference picture shown with the option (Google Forms allows one per option). */
  media: z.array(mediaSchema).max(1).optional(),
});
export type Option = z.infer<typeof optionSchema>;

const keyed = {
  key: z.string().max(4000),
  keyNorm: z.string().max(4000),
  required: z.boolean(),
};

const itemBase = {
  id,
  title,
  description: z.string().max(5000).optional(),
  media: z.array(mediaSchema).max(20).optional(),
};

export const gridColumnSchema = z.object({ id, label: z.string().max(500), formerLabels });
export type GridColumn = z.infer<typeof gridColumnSchema>;

export const gridRowSchema = z.object({
  id,
  label: z.string().max(2000),
  ...keyed,
  /** Points per column id; a column missing here is worth 0. */
  points: z.record(z.string(), points),
});
export type GridRow = z.infer<typeof gridRowSchema>;

export const gridItemSchema = z.object({
  ...itemBase,
  type: z.literal("grid"),
  columns: z.array(gridColumnSchema).max(20),
  rows: z.array(gridRowSchema).max(200),
});

const choiceType = z.enum(["single_choice", "multi_choice", "dropdown"]);
export const choiceItemSchema = z.object({
  ...itemBase,
  ...keyed,
  type: choiceType,
  options: z.array(optionSchema).max(200),
  role: z.enum(FIELD_ROLES).optional(),
});

export const textItemSchema = z.object({
  ...itemBase,
  ...keyed,
  type: z.enum(["short_text", "long_text"]),
  role: z.enum(FIELD_ROLES).optional(),
});

export const textBlockSchema = z.object({ ...itemBase, type: z.literal("text_block") });
export const mediaBlockSchema = z.object({ ...itemBase, type: z.literal("media_block") });

export const itemSchema = z.discriminatedUnion("type", [
  gridItemSchema,
  choiceItemSchema,
  textItemSchema,
  textBlockSchema,
  mediaBlockSchema,
]);
export type Item = z.infer<typeof itemSchema>;
export type ItemType = Item["type"];
export type GridItem = z.infer<typeof gridItemSchema>;
export type ChoiceItem = z.infer<typeof choiceItemSchema>;
export type TextItem = z.infer<typeof textItemSchema>;
export const ITEM_TYPES: readonly ItemType[] = [
  "grid",
  "single_choice",
  "multi_choice",
  "dropdown",
  "short_text",
  "long_text",
  "text_block",
  "media_block",
];

export const sectionSchema = z.object({
  id,
  title,
  description: z.string().max(5000).optional(),
  media: z.array(mediaSchema).max(20).optional(),
  items: z.array(itemSchema).max(300),
});
export type Section = z.infer<typeof sectionSchema>;

export const rubricSchema = z.object({
  id,
  taskId: z.number().int().positive().optional(),
  title: z.string().max(500),
  description: z.string().max(10000),
  version: z.number().int().positive(),
  status: z.enum(RUBRIC_STATUSES),
  source: z.enum(RUBRIC_SOURCES),
  sourceRef: z.string().max(500).optional(),
  sections: z.array(sectionSchema).max(100),
});
export type Rubric = z.infer<typeof rubricSchema>;

/** One answer: an option label (single/dropdown/grid row), several labels (multi), or free text. */
export type AnswerValue = string | string[];
export type Answers = Record<string, AnswerValue>;

/**
 * Own-property lookup for maps keyed by question titles: a question titled "constructor", "toString" or
 * "__proto__" must never read Object.prototype.
 */
export function own<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** Set an own property even for keys like "__proto__" (plain assignment would change the prototype). */
export function setOwn<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, { value, enumerable: true, writable: true, configurable: true });
}

/** Collapse whitespace exactly like the checker's `norm_ws` and S2's `normKey`. */
export function normKey(s: string): string {
  return s.split(/\s+/).filter(Boolean).join(" ");
}

export function gridRowKey(itemTitle: string, rowLabel: string): string {
  return `${itemTitle} [${rowLabel}]`;
}

export type UnitKind = "grid_row" | "single_choice" | "multi_choice" | "dropdown" | "short_text" | "long_text";

/** An answerable unit = one column in the responses sheet = one row the checker may pre-answer. */
export interface Unit {
  key: string;
  keyNorm: string;
  kind: UnitKind;
  required: boolean;
  /** Item title (grid) or question title. */
  title: string;
  /** Grid row label; null otherwise. */
  row: string | null;
  sectionId: string;
  itemId: string;
  /** Option labels with points; empty for text units. `formerLabels`: see `optionSchema`. */
  options: { label: string; points: number; media?: Media[]; formerLabels?: string[] }[];
  role?: FieldRole;
}

export function isAnswerable(item: Item): boolean {
  return item.type !== "text_block" && item.type !== "media_block";
}

/** Every answerable unit in sheet order. */
export function unitsOf(rubric: Pick<Rubric, "sections">): Unit[] {
  const out: Unit[] = [];
  for (const section of rubric.sections) {
    for (const item of section.items) {
      if (item.type === "grid") {
        for (const row of item.rows) {
          out.push({
            key: row.key,
            keyNorm: row.keyNorm,
            kind: "grid_row",
            required: row.required,
            title: item.title,
            row: row.label,
            sectionId: section.id,
            itemId: item.id,
            options: item.columns.map((c) => ({ label: c.label, points: row.points[c.id] ?? 0, ...(c.formerLabels?.length ? { formerLabels: c.formerLabels } : {}) })),
          });
        }
      } else if (item.type === "single_choice" || item.type === "multi_choice" || item.type === "dropdown") {
        out.push({
          key: item.key,
          keyNorm: item.keyNorm,
          kind: item.type,
          required: item.required,
          title: item.title,
          row: null,
          sectionId: section.id,
          itemId: item.id,
          options: item.options.map((o) => ({ label: o.label, points: o.points, ...(o.media ? { media: o.media } : {}), ...(o.formerLabels?.length ? { formerLabels: o.formerLabels } : {}) })),
          role: item.role,
        });
      } else if (item.type === "short_text" || item.type === "long_text") {
        out.push({
          key: item.key,
          keyNorm: item.keyNorm,
          kind: item.type,
          required: item.required,
          title: item.title,
          row: null,
          sectionId: section.id,
          itemId: item.id,
          options: [],
          role: item.role,
        });
      }
    }
  }
  return withInferredComment(out);
}

/**
 * S53: a sheet whose comment field was never marked "comment to the student" (an import that did not recognise
 * "Comments: reasons for losing points…") still has one — the only unmarked long text whose title says "comment" and
 * not "teacher". Without it the comment would be neither stored, shown before Submit nor sent to Moodle.
 */
function withInferredComment(units: Unit[]): Unit[] {
  if (units.some((u) => u.role === "student_comment")) return units;
  const candidates = units.filter((u) => u.kind === "long_text" && !u.role && /comment/i.test(u.title) && !/teacher/i.test(u.title));
  if (candidates.length !== 1) return units;
  return units.map((u): Unit => (u === candidates[0] ? { ...u, role: "student_comment" } : u));
}

/** Recompute every `key`/`keyNorm` from the current titles (the builder calls this on every edit). */
export function withDerivedKeys<R extends Pick<Rubric, "sections">>(rubric: R): R {
  return {
    ...rubric,
    sections: rubric.sections.map((section) => ({
      ...section,
      items: section.items.map((item): Item => {
        if (item.type === "grid") {
          return {
            ...item,
            rows: item.rows.map((row) => {
              const key = gridRowKey(item.title, row.label);
              return { ...row, key, keyNorm: normKey(key) };
            }),
          };
        }
        if (isAnswerable(item)) return { ...item, key: item.title, keyNorm: normKey(item.title) } as Item;
        return item;
      }),
    })),
  };
}

function optionMedia(item: Item): Media[] {
  if (item.type !== "single_choice" && item.type !== "multi_choice" && item.type !== "dropdown") return [];
  return item.options.flatMap((o) => o.media ?? []);
}

/** All media references (section, item, media-block and option media) in sheet order. */
export function mediaOf(rubric: Pick<Rubric, "sections">): Media[] {
  return rubric.sections.flatMap((s) => [...(s.media ?? []), ...s.items.flatMap((i) => [...(i.media ?? []), ...optionMedia(i)])]);
}

/** Rewrite every media reference (section, item and option media), keeping everything else. */
export function mapMedia<R extends Pick<Rubric, "sections">>(rubric: R, fn: (m: Media) => Media): R {
  const all = (list?: Media[]) => (list ? list.map(fn) : list);
  return {
    ...rubric,
    sections: rubric.sections.map((s) => ({
      ...s,
      ...(s.media ? { media: all(s.media) } : {}),
      items: s.items.map((i): Item => {
        const base = i.media ? { ...i, media: all(i.media) } : i;
        if (base.type === "single_choice" || base.type === "multi_choice" || base.type === "dropdown") {
          return { ...base, options: base.options.map((o) => (o.media ? { ...o, media: all(o.media) } : o)) };
        }
        return base;
      }),
    })),
  };
}

export function parseRubric(data: unknown): Rubric {
  return rubricSchema.parse(data);
}
