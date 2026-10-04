import { and, eq } from "drizzle-orm";
import { loadTask } from "@/lib/allocation/access";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, courseStudents, gradeDrafts, grades, students, submissions, users } from "@/lib/db/schema";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import { type CopyBadge, copyBadges } from "@/lib/grades/similarity";
import { isEffectivelyLate } from "@/lib/moodle/sync";
import { reviewBucket } from "@/lib/review/state";
import { importedDoneStudents } from "./imported";

type Reader = Pick<Db, "select">;

/**
 * Where a submitted student is: not started, being graded (a draft, opened, or returned by the reviewer), waiting for
 * review (also after a change), approved, or completed by an imported responses-sheet grading. Every app grade goes
 * through review, so there is no plain "graded".
 */
export const SUBMISSION_STATES = ["to-do", "in-progress", "to-review", "approved", "graded-imported"] as const;
export type SubmissionState = (typeof SUBMISSION_STATES)[number];

export interface SubmissionRow {
  studentId: number;
  name: string;
  code: string | null;
  moodleStatus: "new" | "draft" | "submitted" | "reopened";
  submittedAt: Date | null;
  /** Late after any extension. */
  late: boolean;
  extensionUntil: Date | null;
  fileCount: number;
  grader: { id: number; name: string } | null;
  state: SubmissionState;
  /** The student's copy group on this task, when flagged. */
  copy: CopyBadge | null;
}

export interface TaskSubmissions {
  task: { id: number; title: string; courseId: number; archived: boolean; removed: boolean };
  rows: SubmissionRow[];
  /** Students of the course with no submission row for the task. */
  notSubmitted: { studentId: number; name: string; code: string | null }[];
}

export interface LoadOptions {
  /** Students an imported grading completes (S27); see `importedDoneStudents`. */
  importedDone?: (db: Reader, taskId: number) => Set<number>;
}

/** Admin list of a task's submissions: who submitted, who grades them, and how far they are. Read-only. */
export function loadTaskSubmissions(db: Reader, actor: Actor, taskId: number, opts: LoadOptions = {}): TaskSubmissions {
  assertAdmin(db, actor);
  const task = loadTask(db, taskId);
  const courseId = task.courseId!;
  const enrolled = db
    .select({ id: students.id, name: students.fullName, code: students.code })
    .from(courseStudents)
    .innerJoin(students, eq(students.id, courseStudents.studentId))
    .where(eq(courseStudents.courseId, courseId))
    .all();
  const subs = new Map(db.select().from(submissions).where(eq(submissions.taskId, taskId)).all().map((s) => [s.studentId, s]));
  const assigned = new Map(
    db
      .select({ studentId: allocations.studentId, graderId: allocations.graderId, openedAt: allocations.openedAt, graderName: users.fullName })
      .from(allocations)
      .innerJoin(users, eq(users.id, allocations.graderId))
      .where(eq(allocations.taskId, taskId))
      .all()
      .map((a) => [a.studentId, a]),
  );
  const drafts = new Set(
    db
      .select({ s: gradeDrafts.studentId, g: gradeDrafts.graderId })
      .from(gradeDrafts)
      .where(eq(gradeDrafts.taskId, taskId))
      .all()
      .map((d) => `${d.s}:${d.g}`),
  );
  const current = new Map(
    db
      .select()
      .from(grades)
      .where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true)))
      .all()
      .map((g) => [g.studentId, g]),
  );
  const scores = loadScores(db as Db, [taskId]);
  const imported = (opts.importedDone ?? importedDoneStudents)(db, taskId);
  const copies = copyBadges(db, actor, taskId);

  const stateOf = (studentId: number): SubmissionState => {
    const grade = current.get(studentId);
    if (grade) {
      const bucket = reviewBucket(grade, scores.get(scoreKey(taskId, studentId)) ?? null);
      return bucket === "approved" ? "approved" : bucket === "returned" ? "in-progress" : "to-review";
    }
    if (imported.has(studentId)) return "graded-imported";
    const a = assigned.get(studentId);
    return a && (a.openedAt || drafts.has(`${studentId}:${a.graderId}`)) ? "in-progress" : "to-do";
  };

  const rows: SubmissionRow[] = [];
  const notSubmitted: TaskSubmissions["notSubmitted"] = [];
  for (const s of enrolled) {
    const sub = subs.get(s.id);
    if (!sub) {
      notSubmitted.push({ studentId: s.id, name: s.name, code: s.code });
      continue;
    }
    const a = assigned.get(s.id);
    rows.push({
      studentId: s.id,
      name: s.name,
      code: s.code,
      moodleStatus: sub.status,
      submittedAt: sub.timemodified,
      late: isEffectivelyLate(sub),
      extensionUntil: sub.extensionUntil,
      fileCount: sub.files?.length ?? 0,
      grader: a ? { id: a.graderId, name: a.graderName } : null,
      state: stateOf(s.id),
      copy: copies.get(s.id) ?? null,
    });
  }
  const byName = (x: { name: string }, y: { name: string }) => x.name.localeCompare(y.name, "en", { numeric: true });
  return {
    task: { id: task.id, title: task.title, courseId, archived: task.courseStatus === "archived", removed: task.removedAt !== null },
    rows: rows.sort(byName),
    notSubmitted: notSubmitted.sort(byName),
  };
}

/**
 * "Assign to…" only while the task can change: not removed from Moodle, course not archived. The allocation board's
 * reassign checks the archive itself; a removed task is refused here.
 */
export function assertAssignable(db: Reader, taskId: number): void {
  const task = loadTask(db, taskId);
  if (task.removedAt !== null) throw new DomainError("task_removed", "This assignment was removed from Moodle; its allocations can no longer change.");
  if (task.courseStatus === "archived") throw new DomainError("course_archived", "The course is archived; its allocations can no longer change.");
}

export const SUBMISSION_FILTERS = ["all", "submitted", "unassigned", "not-graded", "late"] as const;
export type SubmissionFilter = (typeof SUBMISSION_FILTERS)[number];
export const SUBMISSION_SORTS = ["name", "submitted", "state", "grader"] as const;
export type SubmissionSort = (typeof SUBMISSION_SORTS)[number];

const NOT_GRADED: ReadonlySet<SubmissionState> = new Set(["to-do", "in-progress"]);

const MATCHES: Record<SubmissionFilter, (r: SubmissionRow) => boolean> = {
  all: () => true,
  submitted: (r) => r.moodleStatus === "submitted",
  unassigned: (r) => r.grader === null && r.state !== "graded-imported",
  "not-graded": (r) => NOT_GRADED.has(r.state),
  late: (r) => r.late,
};

/** Rows per filter chip. */
export function filterCounts(rows: readonly SubmissionRow[]): Record<SubmissionFilter, number> {
  return Object.fromEntries(SUBMISSION_FILTERS.map((f) => [f, rows.filter(MATCHES[f]).length])) as Record<SubmissionFilter, number>;
}

/** Filter, search (name or code, any case) and sort; ties fall back to the name. */
export function arrangeSubmissions(
  rows: readonly SubmissionRow[],
  opts: { filter?: SubmissionFilter; q?: string; sort?: SubmissionSort; dir?: "asc" | "desc" } = {},
): SubmissionRow[] {
  const q = opts.q?.trim().toLocaleLowerCase() ?? "";
  const byName = (a: SubmissionRow, b: SubmissionRow) => a.name.localeCompare(b.name, "en", { numeric: true });
  const rank = (s: SubmissionState) => SUBMISSION_STATES.indexOf(s);
  const sorters: Record<SubmissionSort, (a: SubmissionRow, b: SubmissionRow) => number> = {
    name: byName,
    submitted: (a, b) => (a.submittedAt?.getTime() ?? Infinity) - (b.submittedAt?.getTime() ?? Infinity),
    state: (a, b) => rank(a.state) - rank(b.state),
    // unassigned last
    grader: (a, b) => (a.grader?.name ?? "￿").localeCompare(b.grader?.name ?? "￿", "en"),
  };
  const sorter = sorters[opts.sort ?? "name"];
  const sign = opts.dir === "desc" ? -1 : 1;
  return rows
    .filter(MATCHES[opts.filter ?? "all"])
    .filter((r) => !q || r.name.toLocaleLowerCase().includes(q) || (r.code ?? "").toLocaleLowerCase().includes(q))
    .sort((a, b) => sign * sorter(a, b) || byName(a, b));
}
