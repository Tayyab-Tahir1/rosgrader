import { and, eq, inArray, isNull } from "drizzle-orm";
import { assertAdmin } from "@/lib/auth/authorize";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import {
  allocationDrops,
  allocations,
  courseStudents,
  gradeDrafts,
  grades,
  gradingMarks,
  students,
  submissions,
  type Task,
  tasks,
  users,
} from "@/lib/db/schema";
import { isEffectivelyLate } from "@/lib/moodle/sync";
import { compareTasks } from "@/lib/allocation/rotation";
import { importedDoneKeys, importedGradings, type ImportedGrading } from "@/lib/history/responses/imported-done";
import { loadScores, scoreKey } from "./repo";
import { hasSubmittedWork } from "@/lib/moodle/eligibility";

type Reader = Pick<Db, "select">;

export type CellStatus = "graded" | "in-progress" | "submitted" | "missing";

export interface MatrixCell {
  status: CellStatus;
  /** Moodle status when not submitted ("new" / "draft") or none. */
  detail: "draft" | "no-submission" | null;
  late: boolean;
  extensionUntil: Date | null;
  graderId: number | null;
  /** Final score (override ?? rubric + adjustments). */
  points: number | null;
  /** Rubric + adjustments when an override replaced it (shown as "computed"). */
  computed: number | null;
  overridden: boolean;
  adjusted: boolean;
  dropped: { by: string; at: Date; reason: string | null } | null;
  /** S27: the latest imported responses-sheet grading when there is no app grade (graded unless resubmitted). */
  imported: Omit<ImportedGrading, "taskId" | "studentId"> | null;
}

export interface MatrixRow {
  student: { id: number; name: string; code: string | null };
  cells: MatrixCell[];
}

export interface TaskStats {
  task: Task;
  total: number;
  submitted: number;
  graded: number;
  late: number;
  /** Share of auto-answered rows the grader kept, over all grades with stored auto answers; null if none. */
  autoAgreement: number | null;
}

export interface CourseOverview {
  tasks: TaskStats[];
  rows: MatrixRow[];
  graders: { id: number; name: string }[];
}

/** Agreement between checker suggestions and final answers over a set of grades. */
export function autoAgreement(list: { answers: Record<string, unknown>; autoAnswers: Record<string, string> | null }[]): number | null {
  let kept = 0;
  let total = 0;
  for (const g of list) {
    if (!g.autoAnswers) continue;
    for (const [key, auto] of Object.entries(g.autoAnswers)) {
      total += 1;
      if (Object.hasOwn(g.answers, key) && g.answers[key] === auto) kept += 1;
    }
  }
  return total === 0 ? null : kept / total;
}

/** Students × tasks matrix of a course (admin only). */
export function courseOverview(db: Reader, actor: Actor, courseId: number): CourseOverview {
  assertAdmin(db, actor);
  const taskList = db
    .select()
    .from(tasks)
    .where(eq(tasks.courseId, courseId))
    .all()
    .filter((t) => !t.removedAt)
    .sort(compareTasks);
  const ids = taskList.map((t) => t.id);
  const roster = db
    .select({ id: students.id, name: students.fullName, code: students.code })
    .from(courseStudents)
    .innerJoin(students, eq(students.id, courseStudents.studentId))
    .where(eq(courseStudents.courseId, courseId))
    .all()
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const none = ids.length === 0;
  const subs = none ? [] : db.select().from(submissions).where(inArray(submissions.taskId, ids)).all();
  const allocs = none ? [] : db.select().from(allocations).where(inArray(allocations.taskId, ids)).all();
  const current = none ? [] : db.select().from(grades).where(and(inArray(grades.taskId, ids), eq(grades.isCurrent, true))).all();
  const marks = none ? [] : db.select().from(gradingMarks).where(and(inArray(gradingMarks.taskId, ids), eq(gradingMarks.done, true))).all();
  const drafts = none ? [] : db.select({ t: gradeDrafts.taskId, s: gradeDrafts.studentId }).from(gradeDrafts).where(inArray(gradeDrafts.taskId, ids)).all();
  const drops = none
    ? []
    : db.select().from(allocationDrops).where(and(inArray(allocationDrops.taskId, ids), isNull(allocationDrops.resolvedAt))).all();
  const names = new Map(db.select({ id: users.id, name: users.fullName }).from(users).all().map((u) => [u.id, u.name]));
  const scores = loadScores(db, ids);
  const imports = importedGradings(db, ids);
  const k = scoreKey;
  const subBy = new Map(subs.map((s) => [k(s.taskId, s.studentId), s]));
  const allocBy = new Map(allocs.map((a) => [k(a.taskId, a.studentId), a]));
  const gradeBy = new Map(current.map((g) => [k(g.taskId, g.studentId), g]));
  const markBy = new Set(marks.map((m) => k(m.taskId, m.studentId)));
  const draftBy = new Set(drafts.map((d) => k(d.t, d.s)));
  const dropBy = new Map(drops.map((d) => [k(d.taskId, d.studentId), d]));

  const rows: MatrixRow[] = roster.map((st) => ({
    student: st,
    cells: taskList.map((t): MatrixCell => {
      const key = k(t.id, st.id);
      const sub = subBy.get(key);
      const alloc = allocBy.get(key);
      const grade = gradeBy.get(key);
      const score = scores.get(key);
      // an open drop only matters while nobody holds the student (an import may re-allocate without closing it)
      const drop = allocBy.has(key) ? undefined : dropBy.get(key);
      // S52: handed-in work only (a reopened attempt waits for the student; an empty record holds nothing)
      const submitted = sub !== undefined && hasSubmittedWork(sub);
      const imp = grade ? undefined : imports.get(key);
      const status: CellStatus =
        grade || markBy.has(key) || (imp && !imp.resubmitted) ? "graded" : submitted && alloc && (alloc.openedAt || draftBy.has(key)) ? "in-progress" : submitted ? "submitted" : "missing";
      return {
        status,
        detail: sub?.status === "draft" ? "draft" : !submitted && status === "missing" ? "no-submission" : null,
        late: Boolean(sub && isEffectivelyLate(sub)),
        extensionUntil: sub?.extensionUntil ?? null,
        graderId: grade?.graderId ?? alloc?.graderId ?? null,
        points: score?.final ?? null,
        computed: score?.overridden ? score.computed : null,
        overridden: score?.overridden ?? false,
        adjusted: (score?.adjustments.length ?? 0) > 0,
        dropped: drop ? { by: names.get(drop.graderId) ?? "Unknown", at: drop.droppedAt, reason: drop.reason } : null,
        imported: imp ? { source: imp.source, grade: imp.grade, gradedAt: imp.gradedAt, graderName: imp.graderName, resubmitted: imp.resubmitted } : null,
      };
    }),
  }));

  const taskStats: TaskStats[] = taskList.map((t, i) => {
    const cells = rows.map((r) => r.cells[i]);
    return {
      task: t,
      total: rows.length,
      submitted: cells.filter((c) => c.status !== "missing").length,
      graded: cells.filter((c) => c.status === "graded").length,
      late: cells.filter((c) => c.late).length,
      autoAgreement: autoAgreement(current.filter((g) => g.taskId === t.id)),
    };
  });
  const graderIds = [...new Set([...allocs.map((a) => a.graderId), ...current.map((g) => g.graderId)])];
  return {
    tasks: taskStats,
    rows,
    graders: graderIds.map((id) => ({ id, name: names.get(id) ?? "Unknown" })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export interface GraderStats {
  id: number;
  name: string;
  role: "admin" | "grader";
  active: boolean;
  assigned: number;
  graded: number;
  remaining: number;
  dropped: number;
  /** Mean minutes from first opening a student to saving the grade (sessions under 8 h); null without data. */
  avgMinutes: number | null;
  perTask: { taskId: number; title: string; assigned: number; graded: number }[];
}

const MAX_SESSION_MS = 8 * 3_600_000;

/** Workload, progress and average grading time per user for a course (admin only). */
export function graderStats(db: Reader, actor: Actor, courseId: number): GraderStats[] {
  assertAdmin(db, actor);
  const taskList = db.select().from(tasks).where(eq(tasks.courseId, courseId)).all().filter((t) => !t.removedAt).sort(compareTasks);
  const ids = taskList.map((t) => t.id);
  const people = db.select().from(users).all();
  const allocs = ids.length ? db.select().from(allocations).where(inArray(allocations.taskId, ids)).all() : [];
  const current = ids.length ? db.select().from(grades).where(and(inArray(grades.taskId, ids), eq(grades.isCurrent, true))).all() : [];
  const drops = ids.length ? db.select().from(allocationDrops).where(inArray(allocationDrops.taskId, ids)).all() : [];
  const gradeBy = new Map(current.map((g) => [scoreKey(g.taskId, g.studentId), g]));
  const importedDone = importedDoneKeys(db, ids);
  return people
    .filter((u) => u.active || allocs.some((a) => a.graderId === u.id))
    .map((u) => {
      const mine = allocs.filter((a) => a.graderId === u.id);
      const graded = mine.filter((a) => gradeBy.has(scoreKey(a.taskId, a.studentId)) || importedDone.has(scoreKey(a.taskId, a.studentId)));
      const durations = graded
        .filter((a) => gradeBy.has(scoreKey(a.taskId, a.studentId)))
        .map((a) => {
          const g = gradeBy.get(scoreKey(a.taskId, a.studentId))!;
          return a.openedAt ? g.createdAt.getTime() - a.openedAt.getTime() : NaN;
        })
        .filter((ms) => Number.isFinite(ms) && ms > 0 && ms < MAX_SESSION_MS);
      return {
        id: u.id,
        name: u.fullName,
        role: u.role,
        active: u.active,
        assigned: mine.length,
        graded: graded.length,
        remaining: mine.length - graded.length,
        dropped: drops.filter((d) => d.graderId === u.id).length,
        avgMinutes: durations.length ? durations.reduce((s, x) => s + x, 0) / durations.length / 60_000 : null,
        perTask: taskList.map((t) => ({
          taskId: t.id,
          title: t.title,
          assigned: mine.filter((a) => a.taskId === t.id).length,
          graded: graded.filter((a) => a.taskId === t.id).length,
        })),
      };
    })
    .sort((a, b) => b.assigned - a.assigned || a.name.localeCompare(b.name));
}
