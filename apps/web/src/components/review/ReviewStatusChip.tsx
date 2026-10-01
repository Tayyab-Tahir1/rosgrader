import { StatusChip } from "@/components/status/StatusChip";
import type { ReviewBucket } from "@/lib/review/state";

const CHIP = {
  to_review: { status: "submitted", label: "Waiting for review" },
  returned: { status: "warn", label: "Returned" },
  approved: { status: "graded", label: "Approved" },
  changed: { status: "warn", label: "Changed after approval" },
} as const;

/** The review state of a grade, worded for whoever looks at it (`for="grader"` says "Waiting for review"). */
export function ReviewStatusChip({ bucket, published = false, className }: { bucket: ReviewBucket; published?: boolean; className?: string }) {
  const chip = bucket === "approved" && published ? { status: "pass" as const, label: "Published" } : CHIP[bucket];
  return (
    <span data-testid="review-status" data-bucket={bucket} className="inline-flex">
      <StatusChip status={chip.status} label={chip.label} className={className} />
    </span>
  );
}
