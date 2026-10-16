import { randomUUID } from "node:crypto";
import { and, desc, eq, gt } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import { sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { grades, publishLog } from "@/lib/db/schema";
import { loadTask } from "@/lib/allocation/access";
import { assertReviewer } from "@/lib/review/reviewer";
import { MoodleAccessError, MoodleAuthError } from "@/lib/moodle/errors";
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
  /** S46: whose Moodle connection the port uses (recorded in the audit; Moodle records the grade under it). */
  moodleAccount?: { userId: number; via: "own" | "fallback" };
  /** S46: the final score each selected student had on the reviewer's page; a student whose score changed since is skipped. */
  expectedScores?: ReadonlyMap<number, number>;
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
  /** Set when the run stopped early because the actor stopped being the reviewing admin; the rest was not sent. */
  stopped?: string;
  /**
   * S46: Moodle refused the account itself (expired token, or no right to grade) in the middle of the run: the run
   * stopped there with nothing logged as failed for that student, so the caller can try another admin's account.
   */
  accountRefused?: { kind: "auth" | "access"; message: string };
  /** S46: selected students whose final score changed since the page was shown (not sent; reload and check). */
  stale: number;
  results: StudentResult[];
}

/** A claim older than this is a crashed run's: the student may be claimed again. */
const CLAIM_TTL_MS = 5 * 60_000;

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
  // Only the course's reviewing admin publishes (Apply and Dry run alike); everyone else gets the preview read-only.
  const task = loadTask(db, input.taskId);
  if (task.courseId === null) throw new DomainError("task_without_course", "Task is not attached to a course");
  assertReviewer(db, actor, task.courseId);
  const preview = buildPublishPreview(db, actor, input.taskId, input.assignment, { includeAdjustments: input.includeAdjustments });
  if (preview.readOnly) throw new DomainError("course_archived", "This course is archived or the assignment was removed: publishing is read-only.");
  const workflow = input.assignment.markingWorkflow ? (input.workflowState ?? "") : "";
  if (!WORKFLOW_STATES.includes(workflow)) throw new DomainError("invalid_workflow", "Unknown marking workflow state");
  const wanted = input.studentIds ? new Set(input.studentIds) : null;
  const fresh = (r: PublishRow) => !input.expectedScores?.has(r.studentId) || input.expectedScores.get(r.studentId) === r.score;
  const chosen = preview.rows.filter((r) => SENDABLE.includes(r.status) && (!wanted || wanted.has(r.studentId)));
  const todo: PublishRow[] = chosen.filter(fresh);
  const runId = randomUUID();
  const result: ApplyResult = { runId, mode: preview.mode, sent: 0, failed: 0, dryRun: 0, skipped: preview.rows.length - todo.length, results: [], stale: chosen.length - todo.length };

  const insertLog = (row: PublishRow, status: StudentResult["status"], error?: string) =>
    db
      .insert(publishLog)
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
      .returning({ id: publishLog.id })
      .get().id;
  const report = (row: PublishRow, status: StudentResult["status"], error?: string) =>
    result.results.push({ studentId: row.studentId, name: row.name, score: row.score!, status, ...(error ? { error } : {}) });

  /**
   * Claim a student before Moodle is contacted: one IMMEDIATE transaction that refuses when another run holds a fresh
   * claim ("sending", < 5 min) or has already sent this very score and comment. Two overlapping Applies (a double
   * click, two admins) therefore send each student once.
   */
  const claim = (row: PublishRow): number | null =>
    db.transaction(
      (tx) => {
        // the reviewer is checked again for every student: a change of reviewer in the middle of a run stops it
        assertReviewer(tx, actor, task.courseId!);
        // the wall clock at this moment — a run can take minutes, and the freshness check must see each claim's real age
        const claimedAt = new Date();
        const busy = tx
          .select({ id: publishLog.id })
          .from(publishLog)
          .where(and(eq(publishLog.taskId, input.taskId), eq(publishLog.studentId, row.studentId), eq(publishLog.status, "sending"), gt(publishLog.createdAt, new Date(claimedAt.getTime() - CLAIM_TTL_MS))))
          .get();
        if (busy) return null;
        const sent = tx
          .select()
          .from(publishLog)
          .where(and(eq(publishLog.taskId, input.taskId), eq(publishLog.studentId, row.studentId), eq(publishLog.status, "sent")))
          .orderBy(desc(publishLog.id))
          .get();
        if (sent && sent.score === row.score && sent.feedbackHash === sha256(row.feedback)) return null;
        return tx
          .insert(publishLog)
          .values({ runId, taskId: input.taskId, studentId: row.studentId, gradeId: row.gradeId, actorId: actor.id, status: "sending", dryRun: false, score: row.score!, feedback: row.feedback, feedbackHash: sha256(row.feedback), createdAt: claimedAt })
          .returning({ id: publishLog.id })
          .get().id;
      },
      { behavior: "immediate" },
    );

  for (const row of todo) {
    if (preview.mode === "dry_run") {
      try {
        assertReviewer(db, actor, task.courseId!);
      } catch (error) {
        if (!(error instanceof AccessDeniedError)) throw error;
        result.stopped = error.message;
        break;
      }
      insertLog(row, "dry_run");
      report(row, "dry_run");
      result.dryRun += 1;
      continue;
    }
    let claimed: number | null;
    try {
      claimed = claim(row);
    } catch (error) {
      if (!(error instanceof AccessDeniedError)) throw error;
      result.stopped = error.message;
      break;
    }
    if (claimed === null) {
      result.skipped += 1;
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
      if (error instanceof MoodleAuthError || error instanceof MoodleAccessError) {
        // the account, not the student: release the claim and stop, so another account can send the rest
        db.delete(publishLog).where(eq(publishLog.id, claimed)).run();
        result.accountRefused = { kind: error instanceof MoodleAuthError ? "auth" : "access", message: errorText(error) };
        result.skipped += 1;
        break;
      }
      const message = error instanceof SafeModeBlocked ? error.message : errorText(error);
      db.update(publishLog).set({ status: "failed", error: message }).where(eq(publishLog.id, claimed)).run();
      report(row, "failed", message);
      result.failed += 1;
      continue;
    }
    db.update(publishLog).set({ status: "sent", error: null }).where(eq(publishLog.id, claimed)).run();
    report(row, "sent");
    result.sent += 1;
    if (row.gradeId) db.update(grades).set({ publishedAt: now }).where(and(eq(grades.id, row.gradeId), eq(grades.isCurrent, true))).run();
  }

  audit(
    db,
    {
      actorId: actor.id,
      action: preview.mode === "dry_run" ? "publish.dry_run" : "publish.apply",
      target: `task:${input.taskId}`,
      meta: { runId, sent: result.sent, failed: result.failed, dryRun: result.dryRun, skipped: result.skipped, ...(result.stopped ? { stopped: result.stopped } : {}), ...(result.accountRefused ? { accountRefused: result.accountRefused.kind } : {}), ...(result.stale ? { stale: result.stale } : {}), includeAdjustments: preview.includeAdjustments, workflowState: workflow, requireMeeting: preview.requireMeeting, ...(input.studentIds ? { selected: input.studentIds.length } : {}), ...(input.moodleAccount ? { moodleAccountUserId: input.moodleAccount.userId, via: input.moodleAccount.via } : {}) },
    },
    now,
  );
  return result;
}
