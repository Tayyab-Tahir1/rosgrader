"use server";

import { revalidatePath } from "next/cache";
import type { PublishState } from "@/components/publish/PublishApply";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { applyPublish } from "@/lib/publish/apply";
import { WORKFLOW_STATES, type WorkflowState } from "@/lib/publish/types";
import { markAccessExpired } from "@/lib/moodle/access/connections";
import { kickMailWorker } from "@/lib/mail/worker";
import { publishAccess } from "@/lib/moodle/access/service";
import { MoodleAuthError } from "@/lib/moodle/errors";
import { moodleErrorMessage } from "../../../../_lib/sync";
import { publishPort } from "../../../../_lib/publish-moodle";
import { taskAssignment } from "./load";

function id(value: FormDataEntryValue | null): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new DomainError("invalid_id", "Invalid id");
  return n;
}

/** Apply (or dry-run) the publish for the task — all sendable students, or the one named by `studentId` (retry). */
export async function applyPublishAction(_prev: PublishState, formData: FormData): Promise<PublishState> {
  const admin = await requireAdmin();
  try {
    const taskId = id(formData.get("taskId"));
    // The reviewer publishes with their own Moodle access (S9); without it, publishing is refused with a pointer to connect.
    const access = publishAccess(getDb(), actorOf(admin));
    const port = publishPort(access.token);
    const db = getDb();
    // the assignment is read fresh (grade maximum, marking workflow); the dry run itself then makes no request
    const assignment = await taskAssignment(db, taskId, port);
    const studentId = formData.get("studentId");
    const workflow = String(formData.get("workflowState") ?? "");
    const result = await applyPublish(db, actorOf(admin), {
      taskId,
      assignment,
      port,
      includeAdjustments: formData.get("adjust") === "1",
      workflowState: (WORKFLOW_STATES as readonly string[]).includes(workflow) ? (workflow as WorkflowState) : "",
      studentIds: studentId ? [id(studentId)] : undefined,
    });
    revalidatePath(`/admin/tasks/${taskId}/publish`);
    return {
      result: {
        mode: result.mode,
        sent: result.sent,
        failed: result.failed,
        dryRun: result.dryRun,
        skipped: result.skipped,
        stopped: result.stopped,
        failures: result.results.filter((r) => r.status === "failed").map((r) => ({ name: r.name, error: r.error ?? "" })),
      },
    };
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    if (error instanceof MoodleAuthError && markAccessExpired(getDb(), admin.id)) kickMailWorker();
    return { error: moodleErrorMessage(error) };
  }
}
