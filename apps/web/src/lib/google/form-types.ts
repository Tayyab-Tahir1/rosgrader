export type ItemKind =
  | "short_text"
  | "paragraph"
  | "multiple_choice"
  | "dropdown"
  | "checkbox"
  | "scale"
  | "grid"
  | "checkbox_grid"
  | "date"
  | "time"
  | "section"
  | "text"
  | "image"
  | "unsupported";

export interface RubricImage {
  /** Google's blob id (`s-blob-v1-IMAGE-…`) — the public form data exposes no direct URL. */
  id: string;
  width: number | null;
  height: number | null;
  /** Direct URL when the form data carried one, otherwise null. */
  url: string | null;
}

/** One answerable unit = one column in the responses sheet. */
export interface RubricUnit {
  /** `"<item title> [<row>]"` for grid rows, `"<item title>"` otherwise — identical to the Sheets header. */
  rowKey: string;
  entryId: number;
  /** Grid row label, null for non-grid items. */
  row: string | null;
  required: boolean;
  options: string[];
}

export interface RubricItem {
  id: number;
  kind: ItemKind;
  title: string;
  description: string | null;
  /** Index of the section (page) this item belongs to; sections start at each "section" item. */
  section: number;
  answerable: boolean;
  required: boolean;
  /** Choice / grid-column labels (empty for text inputs). */
  options: string[];
  /** Free-text "Other" choice is allowed. */
  allowOther: boolean;
  /** Grid row labels (empty for non-grid items). */
  rows: string[];
  units: RubricUnit[];
  images: RubricImage[];
  /** Images attached to individual options, keyed by option label. */
  optionImages: Record<string, RubricImage>;
  scale: { min: number; max: number; lowLabel: string | null; highLabel: string | null } | null;
}

export interface Rubric {
  formId: string;
  title: string;
  description: string | null;
  items: RubricItem[];
  /** Flat list of every answerable unit in form order. */
  units: RubricUnit[];
  /** Anything unexpected the parser tolerated (duplicate keys, unsupported item types). */
  warnings: string[];
}
