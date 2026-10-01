import { describe, expect, it } from "vitest";
import { commentHash, reviewBucket } from "./state";

const base = { reviewStatus: "submitted" as const, approvedFinal: null, approvedCommentHash: null, commentStudent: "Good work." };

describe("reviewBucket", () => {
  it("a fresh submission is to review; a returned one is returned", () => {
    expect(reviewBucket(base, 8)).toBe("to_review");
    expect(reviewBucket({ ...base, reviewStatus: "returned" }, 8)).toBe("returned");
  });

  it("approved stays approved only while the final score and the comment match the approval", () => {
    const approved = { ...base, reviewStatus: "approved" as const, approvedFinal: 8, approvedCommentHash: commentHash("Good work.") };
    expect(reviewBucket(approved, 8)).toBe("approved");
    expect(reviewBucket(approved, 7.5)).toBe("changed"); // an adjustment, override, late penalty or re-score
    expect(reviewBucket({ ...approved, commentStudent: "Good work!" }, 8)).toBe("changed");
    expect(reviewBucket(approved, null)).toBe("changed");
  });

  it("whitespace around the comment is not a change; rounding noise is not a change", () => {
    const approved = { ...base, reviewStatus: "approved" as const, approvedFinal: 0.3, approvedCommentHash: commentHash("Good work.") };
    expect(reviewBucket({ ...approved, commentStudent: "  Good work.\n" }, 0.1 + 0.2)).toBe("approved");
    expect(reviewBucket({ ...approved, commentStudent: null, approvedCommentHash: commentHash("") }, 0.3)).toBe("approved");
  });

  it("a resubmission after an approval is submitted with the approval remembered: changed after approval", () => {
    expect(reviewBucket({ ...base, approvedFinal: 8, approvedCommentHash: commentHash("Good work.") }, 8)).toBe("changed");
  });
});
