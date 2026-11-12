import { and, desc, eq, inArray } from "drizzle-orm";
import type { Actor } from "@/lib/auth/types";
import { checkCounts, type CheckCounts, parseReport, similarityHits, similarityLevel, type SimilarityLevel } from "@/lib/checker-client/report";
import type { Db } from "@/lib/db/db";
import { allocations, analysisRuns, gradeDrafts, grades, students, submissions, users } from "@/lib/db/schema";
import { reviewBucket } from "@/lib/review/state";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import { taskSettingsOf } from "@/lib/grades/settings";
import { isEffectivelyLate } from "@/lib/moodle/sync";
import { activeUser, loadTask } from "./access";
import { importedGradings, importedKey, type ImportedGrading } from "@/lib/history/responses/imported-done";
import { closestDistance, gradedBy, type PriorGrading, priorGradings } from "./rotation";
import { hasSubmittedWork } from "@/lib/moodle/eligibility";

type Reader = Pick<Db, "select">;

export type QueueState = "to-do" | "in-progress" | "graded";

export interface QueueRow {
  studentId: number;
  name: string;
  code: string | null;
  submittedAt: Date | null;
  submissionStatus: string | null;
  /**
   * S52: not graded and nothing handed in (no submission, a reopened attempt, an empty one) — handed out before S52, or
   * the student withdrew; nothing to grade, so the grader can drop it.
   */
  nothingSubmitted: boolean;
  /** Milliseconds after the due date (effective lateness: extensions respected); null when on time. */
  lateByMs: number | null;
  extensionUntil: Date | null;
  state: QueueState;
  /** Final score (rubric + adjustments, or override). */
  points: number | null;
  /** Auto-check result — only once the student was opened (analysis runs on open). */
  checks: CheckCounts | null;
  /** Strongest similarity to another student at or above the task's flag threshold. */
  similarity: { studentId: number; name: string; code: string | null; score: number; level: Exclude<SimilarityLevel, "none"> } | null;
  /** Earlier tasks of this course where *this grader* graded the student. */
  mine: PriorGrading[];
  /** Earlier tasks graded by someone else. */
  others: PriorGrading[];
  /** Drop is allowed until grading has started (no draft, no grade). */
  canDrop: boolean;
  /** The current grade was saved in safe mode: never published or appended. */
  testGrade: boolean;
  /** Where the current grade is in the admin review (null while ungraded). */
  review: QueueReview | null;
  /**
   * S27: the latest imported responses-sheet grading when there is no app grade. It makes the row graded unless
   * `resubmitted` (the current submission is newer: to do again). Never published or exported.
   */
  imported: Omit<ImportedGrading, "taskId" | "studentId"> | null;
}

export interface QueueReview {
  /** What the grader sees: waiting for review (also after a change), returned, approved, published. */
  kind: "submitted" | "returned" | "approved" | "published";
  /** The reviewer's return note (kind "returned"); for an edited grade, the summary of what changed. */
  note: string | null;
  /** The grade was approved once and changed since. */
  changedAfterApproval: boolean;
  /** Name of the reviewer who edited the current version. */
  editedBy: string | null;
}

/** Rows the viewer grades on this task: their own allocations only (admins are graders too). */
export function loadQueue(db: Reader, actor: Actor, taskId: number): QueueRow[] {
  const user = activeUser(db, actor);
  const task = loadTask(db, taskId);
  const mine = db
    .select({ studentId: allocations.studentId, openedAt: allocations.openedAt })
    .from(allocations)
    .where(and(eq(allocations.taskId, taskId), eq(allocations.graderId, user.id)))
    .all();
  if (mine.length === 0) return [];
  const ids = mine.map((a) => a.studentId);
  const opened = new Map(mine.map((a) => [a.studentId, a.openedAt]));
  const people = new Map(
    db
      .select({ id: students.id, name: students.fullName, code: students.code })
      .from(students)
      .all()
      .map((s) => [s.id, s]),
  );
  const subs = new Map(
    db
      .select()
      .from(submissions)
      .where(and(eq(submissions.taskId, taskId), inArray(submissions.studentId, ids)))
      .all()
      .map((s) => [s.studentId, s]),
  );
  const current = new Map(
    db
      .select({ g: grades, editedBy: users.fullName })
      .from(grades)
      .leftJoin(users, eq(users.id, grades.editedBy))
      .where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true), inArray(grades.studentId, ids)))
      .all()
      .map((r) => [r.g.studentId, r] as const),
  );
  const drafts = new Set(
    db
      .select({ studentId: gradeDrafts.studentId })
      .from(gradeDrafts)
      .where(and(eq(gradeDrafts.taskId, taskId), eq(gradeDrafts.graderId, user.id)))
      .all()
      .map((d) => d.studentId),
  );
  const scores = loadScores(db, [taskId]);
  const settings = taskSettingsOf(db, taskId);
  const prior = priorGradings(db, taskId, ids);
  const imports = importedGradings(db, [taskId]);

  const subIds = [...subs.values()].map((s) => s.id);
  const runs = subIds.length
    ? db
        .select()
        .from(analysisRuns)
        .where(and(inArray(analysisRuns.submissionId, subIds), eq(analysisRuns.status, "done")))
        .orderBy(desc(analysisRuns.id))
        .all()
    : [];

  return ids.map((studentId) => {
    const person = people.get(studentId);
    const sub = subs.get(studentId);
    const run = sub ? runs.find((r) => r.submissionId === sub.id && r.versionHash === sub.versionHash) : undefined;
    const report = run ? parseReport(run.report) : null;
    const top = report ? similarityHits(report).find((h) => h.studentId !== studentId) : undefined;
    const level = top ? similarityLevel(top.score, settings.similarity) : "none";
    // measured from the effective deadline: the later of the due date and an extension
    const deadline = task.dueAt ? Math.max(task.dueAt.getTime(), sub?.extensionUntil?.getTime() ?? 0) : null;
    const late = sub && deadline !== null && sub.timemodified && isEffectivelyLate(sub) ? sub.timemodified.getTime() - deadline : null;
    const grade = current.get(studentId);
    // an app grade wins; else an imported grading completes the student unless they resubmitted after it
    const imp = grade ? undefined : imports.get(importedKey(taskId, studentId));
    const graded = grade !== undefined || (imp !== undefined && !imp.resubmitted);
    const bucket = grade ? reviewBucket(grade.g, scores.get(scoreKey(taskId, studentId)) ?? null) : null;
    const history = prior.get(studentId) ?? [];
    return {
      studentId,
      name: person?.name ?? `Student #${studentId}`,
      code: person?.code ?? null,
      submittedAt: sub?.timemodified ?? null,
      submissionStatus: sub?.status ?? null,
      nothingSubmitted: !graded && !(sub && hasSubmittedWork(sub)),
      lateByMs: late !== null && late > 0 ? late : null,
      extensionUntil: sub?.extensionUntil ?? null,
      state: graded ? "graded" : drafts.has(studentId) || opened.get(studentId) ? "in-progress" : "to-do",
      points: scores.get(scoreKey(taskId, studentId))?.final ?? null,
      checks: report ? checkCounts(report) : null,
      similarity:
        top && level !== "none"
          ? { studentId: top.studentId, name: people.get(top.studentId)?.name ?? "another student", code: people.get(top.studentId)?.code ?? null, score: top.score, level }
          : null,
      mine: history.filter((p) => gradedBy(p, user.id)),
      others: history.filter((p) => !gradedBy(p, user.id)),
      canDrop: !grade && !drafts.has(studentId),
      testGrade: grade?.g.isTest === true,
      review: grade && bucket
        ? {
            kind: bucket === "returned" ? "returned" : bucket === "approved" ? (grade.g.publishedAt ? "published" : "approved") : "submitted",
            note: bucket === "returned" || grade.g.editedBy ? grade.g.reviewNote : null,
            changedAfterApproval: bucket === "changed",
            editedBy: grade.editedBy,
          }
        : null,
      imported: imp ? { source: imp.source, grade: imp.grade, gradedAt: imp.gradedAt, graderName: imp.graderName, resubmitted: imp.resubmitted } : null,
    } satisfies QueueRow;
  });
}

export type QueueFilter = "all" | QueueState;
export type QueueSort = "default" | "name" | "submitted";

/** 0 without a repeat; 1 / 2 / 3 for a light / medium / strong one (S27: the most recent repeats go last). */
function repeatRank(row: QueueRow): number {
  const d = closestDistance(row.mine);
  return d === null ? 0 : 4 - d;
}

/**
 * Filter + order for the queue page: students this grader graded before go last by default (PLAN §3 rotation; S27:
 * the more recent, the later), then by state (to do → in progress → graded), then name.
 */
export function arrangeQueue(rows: QueueRow[], opts: { filter?: QueueFilter; hideGradedBefore?: boolean; sort?: QueueSort } = {}): QueueRow[] {
  const stateRank: Record<QueueState, number> = { "in-progress": 0, "to-do": 1, graded: 2 };
  const filtered = rows.filter(
    (r) => (opts.filter && opts.filter !== "all" ? r.state === opts.filter : true) && !(opts.hideGradedBefore && r.mine.length > 0),
  );
  const byName = (a: QueueRow, b: QueueRow) => a.name.localeCompare(b.name, "en", { numeric: true });
  const sorters: Record<QueueSort, (a: QueueRow, b: QueueRow) => number> = {
    default: (a, b) => repeatRank(a) - repeatRank(b) || stateRank[a.state] - stateRank[b.state] || byName(a, b),
    name: byName,
    submitted: (a, b) => (a.submittedAt?.getTime() ?? Infinity) - (b.submittedAt?.getTime() ?? Infinity) || byName(a, b),
  };
  return [...filtered].sort(sorters[opts.sort ?? "default"]);
}
