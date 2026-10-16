import type { Status } from "@/components/status/StatusChip";
import type { PublishRowStatus } from "@/lib/publish/preview";

/** How each publish status reads on Review → Publish (icon + label, never colour alone). */
export const PUBLISH_CHIP: Record<PublishRowStatus, { status: Status; label: string }> = {
  ready: { status: "pass", label: "Ready" },
  awaiting_review: { status: "submitted", label: "Awaiting review" },
  returned: { status: "warn", label: "Returned" },
  approval_changed: { status: "warn", label: "Changed after approval" },
  changed: { status: "warn", label: "Changed since published" },
  published: { status: "graded", label: "Published" },
  no_grade: { status: "missing", label: "No grade" },
  needs_rescore: { status: "needs-human", label: "Needs re-score" },
  test_grade: { status: "warn", label: "Test grade — excluded" },
  no_moodle_id: { status: "fail", label: "No Moodle id" },
  out_of_range: { status: "fail", label: "Out of range" },
  not_gradable: { status: "fail", label: "Not gradable" },
  no_meeting: { status: "fail", label: "Held: no TA meeting" },
  low_meeting_score: { status: "fail", label: "Held: TA rating too low" },
};
