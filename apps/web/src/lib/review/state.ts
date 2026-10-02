import { sha256 } from "@/lib/crypto";
import type { Grade } from "@/lib/db/schema";
import { buildFeedback, type FeedbackParts } from "@/lib/publish/feedback";

/** The part of a score record that decides what a student can read: the final score and every reason behind it. */
export interface ScoreView {
  final: number | null;
  adjustments: FeedbackParts["adjustments"];
  override: FeedbackParts["override"];
}

/**
 * Hash of the full student-visible text — the comment plus every adjustment and override reason, whatever the Publish
 * toggle says — so the approval also covers text that can reach Moodle later (a reason edited after approval, or a
 * +2/−2 pair with new reasons, leaves the final score unchanged).
 */
export const feedbackHashOf = (comment: string | null | undefined, score: ScoreView | Pick<ScoreView, "adjustments" | "override"> | null): string =>
  sha256(buildFeedback({ comment: comment ?? null, adjustments: score?.adjustments ?? [], override: score?.override ?? null }, true));

/** Hash of the student comment alone (kept for the grade row; the approval check uses `feedbackHashOf`). */
export const commentHash = (comment: string | null | undefined): string => sha256((comment ?? "").trim());

/**
 * Where a current grade sits in the review flow. `changed` = "changed after approval": the grade was approved once
 * and its final score or student-visible text no longer match what was approved (a resubmission, re-score, adjustment,
 * override or late penalty by anyone but the reviewer's own "Edit and approve"). Derived, never stored, so no code path
 * that changes a score can forget to flip it.
 */
export type ReviewBucket = "to_review" | "returned" | "approved" | "changed";

export function reviewBucket(
  g: Pick<Grade, "reviewStatus" | "approvedFinal" | "approvedFeedbackHash" | "commentStudent">,
  score: ScoreView | null,
): ReviewBucket {
  if (g.reviewStatus === "returned") return "returned";
  if (g.reviewStatus === "submitted") return g.approvedFinal !== null ? "changed" : "to_review";
  const final = score?.final ?? null;
  const sameFinal = final !== null && g.approvedFinal !== null && Math.abs(final - g.approvedFinal) < 1e-9;
  return sameFinal && g.approvedFeedbackHash !== null && feedbackHashOf(g.commentStudent, score) === g.approvedFeedbackHash ? "approved" : "changed";
}

export const BUCKET_LABEL: Record<ReviewBucket, string> = {
  to_review: "To review",
  returned: "Returned",
  approved: "Approved",
  changed: "Changed after approval",
};
