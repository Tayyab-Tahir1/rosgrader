import { sha256 } from "@/lib/crypto";
import type { Grade } from "@/lib/db/schema";

/** Hash of the student comment as the reviewer saw it (surrounding whitespace ignored). */
export const commentHash = (comment: string | null | undefined): string => sha256((comment ?? "").trim());

/**
 * Where a current grade sits in the review flow. `changed` = "changed after approval": the grade was approved once
 * and its final score or student comment no longer match what was approved (a resubmission, re-score, adjustment,
 * override or late penalty by anyone but the reviewer's own "Edit and approve"). Derived, never stored, so no code path
 * that changes a score can forget to flip it.
 */
export type ReviewBucket = "to_review" | "returned" | "approved" | "changed";

export function reviewBucket(g: Pick<Grade, "reviewStatus" | "approvedFinal" | "approvedCommentHash" | "commentStudent">, final: number | null): ReviewBucket {
  if (g.reviewStatus === "returned") return "returned";
  if (g.reviewStatus === "submitted") return g.approvedFinal !== null ? "changed" : "to_review";
  const sameFinal = final !== null && g.approvedFinal !== null && Math.abs(final - g.approvedFinal) < 1e-9;
  return sameFinal && commentHash(g.commentStudent) === g.approvedCommentHash ? "approved" : "changed";
}

export const BUCKET_LABEL: Record<ReviewBucket, string> = {
  to_review: "To review",
  returned: "Returned",
  approved: "Approved",
  changed: "Changed after approval",
};
