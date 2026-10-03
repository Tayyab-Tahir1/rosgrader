import { and, eq } from "drizzle-orm";
import { allocations, type Submission } from "@/lib/db/schema";
import { notify, type Writer } from "./notify";

/** A submission row the Moodle sync rewrote: its state before and after. */
export interface SubmissionChange {
  submissionId: number;
  taskId: number;
  studentId: number;
  before: Pick<Submission, "status" | "versionHash">;
  after: Pick<Submission, "status" | "versionHash">;
}

/** A new version of already-submitted work, or the submission newly reopened in Moodle; null otherwise. */
export function resubmissionKind(c: SubmissionChange): "submitted" | "reopened" | null {
  if (c.after.status === "reopened" && c.before.status !== "reopened") return "reopened";
  if (c.after.status === "submitted" && c.before.status !== "new" && c.after.versionHash !== c.before.versionHash) return "submitted";
  return null;
}

/**
 * Sync hook (inside the sync transaction): the grader holding the student hears about a resubmission or a reopen,
 * once per submission version. Students nobody holds yet are not announced (Distribute picks them up).
 */
export function notifySubmissionChanges(tx: Writer, changes: readonly SubmissionChange[], now: Date): number {
  let written = 0;
  for (const c of changes) {
    const status = resubmissionKind(c);
    if (!status) continue;
    const alloc = tx
      .select({ graderId: allocations.graderId })
      .from(allocations)
      .where(and(eq(allocations.taskId, c.taskId), eq(allocations.studentId, c.studentId)))
      .get();
    if (!alloc) continue;
    written += notify(
      tx,
      { kind: "resubmitted", taskId: c.taskId, studentId: c.studentId, graderId: alloc.graderId, submissionKey: `${c.submissionId}:${c.after.versionHash ?? ""}:${status}`, status },
      now,
    );
  }
  return written;
}
