import { describe, expect, it } from "vitest";
import { feedbackHashOf, reviewBucket, type ScoreView } from "./state";

const noScore = (final: number | null) => ({ final, adjustments: [], override: null });
const adj = (points: number, reason: string) => ({ points, reason, kind: "manual" as const });
const base = { reviewStatus: "submitted" as const, approvedFinal: null, approvedCommentHash: null, approvedFeedbackHash: null, commentStudent: "Good work." };
const approvedAt = (score: ScoreView, comment = "Good work.") => ({
  ...base,
  reviewStatus: "approved" as const,
  approvedFinal: score.final,
  approvedFeedbackHash: feedbackHashOf(comment, score),
  commentStudent: comment,
});

describe("reviewBucket", () => {
  it("a fresh submission is to review; a returned one is returned", () => {
    expect(reviewBucket(base, noScore(8))).toBe("to_review");
    expect(reviewBucket({ ...base, reviewStatus: "returned" }, noScore(8))).toBe("returned");
  });

  it("approved stays approved only while the final score and the student-visible text match the approval", () => {
    const approved = approvedAt(noScore(8));
    expect(reviewBucket(approved, noScore(8))).toBe("approved");
    expect(reviewBucket(approved, noScore(7.5))).toBe("changed"); // an adjustment, override, late penalty or re-score
    expect(reviewBucket({ ...approved, commentStudent: "Good work!" }, noScore(8))).toBe("changed");
    expect(reviewBucket(approved, null)).toBe("changed");
  });

  it("whitespace around the comment is not a change; rounding noise is not a change", () => {
    const approved = approvedAt(noScore(0.3));
    expect(reviewBucket({ ...approved, commentStudent: "  Good work.\n" }, noScore(0.1 + 0.2))).toBe("approved");
    const empty = approvedAt(noScore(0.3), "");
    expect(reviewBucket({ ...empty, commentStudent: null }, noScore(0.3))).toBe("approved");
  });

  it("a resubmission after an approval is submitted with the approval remembered: changed after approval", () => {
    expect(reviewBucket({ ...base, approvedFinal: 8, approvedFeedbackHash: feedbackHashOf("Good work.", noScore(8)) }, noScore(8))).toBe("changed");
  });

  describe("the text that reaches Moodle is part of the approval (fix round 1, item 1)", () => {
    it("an override with the same value and a new reason is a change", () => {
      const before = { final: 7, adjustments: [], override: { value: 7, reason: "appeal decision" } };
      const approved = approvedAt(before);
      expect(reviewBucket(approved, before)).toBe("approved");
      expect(reviewBucket(approved, { ...before, override: { value: 7, reason: "something else entirely" } })).toBe("changed");
    });

    it("a +2 / −2 pair of adjustments with new reasons is a change, although the final score is the same", () => {
      const before = { final: 8, adjustments: [adj(2, "bonus: extra feature"), adj(-2, "penalty: style")], override: null };
      const approved = approvedAt(before);
      const after = { final: 8, adjustments: [adj(2, "bonus: late report"), adj(-2, "penalty: plagiarism suspicion")], override: null };
      expect(reviewBucket(approved, after)).toBe("changed");
      expect(reviewBucket(approved, before)).toBe("approved");
    });

    it("adjustment reasons count whether or not the Publish toggle includes them", () => {
      expect(feedbackHashOf("c", { final: 5, adjustments: [adj(1, "a")], override: null })).not.toBe(feedbackHashOf("c", { final: 5, adjustments: [adj(1, "b")], override: null }));
    });

    it("an approval without a feedback hash (never settled) is not approved", () => {
      expect(reviewBucket({ ...base, reviewStatus: "approved", approvedFinal: 8 }, noScore(8))).toBe("changed");
    });
  });
});
