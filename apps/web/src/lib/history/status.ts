import type { ReviewBucket } from "@/lib/review/state";

/**
 * Where a past grading came from and where an app grade sits in the review flow (S46), as the history views name
 * them. No database access, so client components can import the labels.
 */

export const HISTORY_SOURCES = ["app", "sheet", "upload", "workbook"] as const;
/** The app's own grade, a linked Google responses sheet, an uploaded responses file, or a grading-workbook Done mark. */
export type HistorySource = (typeof HISTORY_SOURCES)[number];

/** Review order: waiting first, published last. */
export const HISTORY_STATUSES = ["awaiting_review", "returned", "changed", "approved", "published"] as const;
export type HistoryStatus = (typeof HISTORY_STATUSES)[number];

export const SOURCE_LABEL: Record<HistorySource, string> = { app: "App", sheet: "Sheet", upload: "Upload", workbook: "Workbook" };

export const STATUS_LABEL: Record<HistoryStatus, string> = {
  awaiting_review: "Awaiting review",
  returned: "Returned",
  changed: "Changed after approval",
  approved: "Approved",
  published: "Published",
};

/** The history's status of an app grade: its review bucket, and "published" once an approved grade reached Moodle. */
export function historyStatus(bucket: ReviewBucket, publishedAt: Date | null): HistoryStatus {
  if (bucket === "to_review") return "awaiting_review";
  if (bucket === "approved") return publishedAt ? "published" : "approved";
  return bucket;
}

export const isHistorySource = (v: string): v is HistorySource => (HISTORY_SOURCES as readonly string[]).includes(v);
export const isHistoryStatus = (v: string): v is HistoryStatus => (HISTORY_STATUSES as readonly string[]).includes(v);
