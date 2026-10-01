import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import { sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { grades, publishLog } from "@/lib/db/schema";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { assertOutboundAllowed, SafeModeBlocked } from "@/lib/safety/guard";
import { buildPublishPreview, type PublishMode, type PublishRow, SENDABLE } from "./preview";
import type { AssignmentInfo, PublishPort, WorkflowState } from "./types";
import { WORKFLOW_STATES } from "./types";

export interface ApplyInput {
  taskId: number;
  assignment: AssignmentInfo;
  port: PublishPort;
  includeAdjustments?: boolean;
  /** Only used when the assignment has marking workflow; "" leaves the state alone. */
  workflowState?: WorkflowState;
  /** Limit the run to these students (default: everything sendable). */
  studentIds?: number[];
}

export interface StudentResult {
  studentId: number;
  name: string;
  score: number;
  status: "sent" | "failed" | "dry_run";
  error?: string;
}

export interface ApplyResult {
  runId: string;
  mode: PublishMode;
  sent: number;
  failed: number;
  dryRun: number;
  /** Rows that were not sendable (already published, no grade, …). */
  skipped: number;
  results: StudentResult[];
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\s+/g, " ").trim().slice(0, 300) || "Moodle did not accept the grade";
}

/**
 * Publish final scores to Moodle, one student at a time (`mod_assign_save_grade`, applytoall=0). Idempotent:
 * students already published and unchanged are skipped, so an Apply (or a retry after a partial failure) only sends
 * what is new, changed or failed. In safe mode without a sandbox course this is a **dry run**: every student gets a
 * log row "would send grade X, feedback Y", `publishedAt` stays empty and Moodle is not contacted at all.
 * Every attempt is logged per student; the run is audited.
 */
export async function applyPublish(db: Db, actor: Actor, input: ApplyInput, now: Date = new Date()): Promise<ApplyResult> {
  assertAdmin(db, actor);
  assertTaskWritable(db, input.taskId);
  const preview = buildPublishPreview(db, actor, input.taskId, input.assignment, { includeAdjustments: input.includeAdjustments });
  if (preview.readOnly) throw new DomainError("course_archived", "This course is archived or the assignment was removed: publishing is read-only.");
  const workflow = input.assignment.markingWorkflow ? (input.workflowState ?? "") : "";
  if (!WORKFLOW_STATES.includes(workflow)) throw new DomainError("invalid_workflow", "Unknown marking workflow state");
  const wanted = input.studentIds ? new Set(input.studentIds) : null;
  const todo: PublishRow[] = preview.rows.filter((r) => SENDABLE.includes(r.status) && (!wanted || wanted.has(r.studentId)));
  const runId = randomUUID();
  const result: ApplyResult = { runId, mode: preview.mode, sent: 0, failed: 0, dryRun: 0, skipped: preview.rows.length - todo.length, results: [] };

  const log = (row: PublishRow, status: StudentResult["status"], error?: string) => {
    db.insert(publishLog)
      .values({
        runId,
        taskId: input.taskId,
        studentId: row.studentId,
        gradeId: row.gradeId,
        actorId: actor.id,
        status,
        dryRun: status === "dry_run",
        score: row.score!,
        feedback: row.feedback,
        feedbackHash: sha256(row.feedback),
        error: error ?? null,
        createdAt: now,
      })
      .run();
    result.results.push({ studentId: row.studentId, name: row.name, score: row.score!, status, ...(error ? { error } : {}) });
  };

  for (const row of todo) {
    if (preview.mode === "dry_run") {
      log(row, "dry_run");
      result.dryRun += 1;
      continue;
    }
    try {
      // the same guard the Moodle client applies again, one level lower
      assertOutboundAllowed(db, { kind: "moodle_write", target: preview.courseMoodleId });
      await input.port.saveGrade({
        courseMoodleId: preview.courseMoodleId,
        assignId: preview.assignId,
        userId: row.moodleUserId!,
        grade: row.score!,
        feedback: row.feedback,
        workflowState: workflow,
      });
    } catch (error) {
      log(row, "failed", error instanceof SafeModeBlocked ? error.message : errorText(error));
      result.failed += 1;
      continue;
    }
    log(row, "sent");
    result.sent += 1;
    if (row.gradeId) db.update(grades).set({ publishedAt: now }).where(and(eq(grades.id, row.gradeId), eq(grades.isCurrent, true))).run();
  }

  audit(
    db,
    {
      actorId: actor.id,
      action: preview.mode === "dry_run" ? "publish.dry_run" : "publish.apply",
      target: `task:${input.taskId}`,
      meta: { runId, sent: result.sent, failed: result.failed, dryRun: result.dryRun, skipped: result.skipped, includeAdjustments: preview.includeAdjustments, workflowState: workflow },
    },
    now,
  );
  return result;
}
