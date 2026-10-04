import type { ResponsesPlan } from "./plan";

/** What the upload route returns to the page: counts and short samples only (never the rows themselves). */
export interface ResponsesImportSummary {
  mode: "dry-run" | "apply";
  counts: ResponsesPlan["counts"];
  samples: ResponsesPlan["samples"];
  fingerprint?: string;
  applied?: { created: number; updated: number; unchanged: number; removed: number };
}
