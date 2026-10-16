import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { allocations, grades, gradingMarks, pendingAllocations, pendingGraders, sheetGradings, type Task, tasks, users } from "@/lib/db/schema";
import { loadScores, scoreKey } from "@/lib/grades/repo";

type Reader = Pick<Db, "select">;

interface PriorGradingBase {
  taskId: number;
  taskTitle: string;
  /** The user's name, or the name as written in the imported workbook for a grader without an account. */
  graderName: string;
  gradedAt: Date | null;
  /** Final score (with adjustments / override); null for Excel-imported "done" marks without a grade. */
  points: number | null;
  /** First line of the comment to the student (or of the workbook comment for imported history). */
  commentFirstLine: string | null;
  /** Set when the entry comes from imported history rather than the app's own grading. */
  imported?: "excel" | "moodle" | "responses_sheet";
  /** Steps back in course task order, removed tasks skipped: 1 = the previous task (S27). Always 1–3. */
  distance: number;
  /** S46: allocated to this grader on that task, not graded yet (no grade, Done mark or imported grading). */
  assigned?: true;
}

/**
 * Someone graded this student on an earlier task of the same course (PLAN §6 "Rotation"): an app user, or a
 * workbook grader who has no account yet (S19 pending grader). A pending entry never matches any user id.
 */
export type PriorGrading = PriorGradingBase & ({ by: "user"; graderId: number } | { by: "pending"; pendingGraderId: number });

/** A prior grading before its distance is known (the union kept: Omit would merge its branches). */
type NewPrior = PriorGrading extends infer T ? (T extends PriorGrading ? Omit<T, "distance"> : never) : never;

/** True when `p` was graded by the user `userId`, or (S46) allocated to them (never for a pending grader's history). */
export function gradedBy(p: PriorGrading, userId: number): boolean {
  return p.by === "user" && p.graderId === userId;
}

export { needsRotationConfirm, onlyAssigned, ROTATION_REACH, type RotationLevel, rotationChip, rotationLevel, rotationPhrase, rotationSentence } from "./rotation-level";
import { ROTATION_REACH } from "./rotation-level";

/** The closest of `list` (smallest distance), or null for an empty list. */
export function closestDistance(list: readonly Pick<PriorGrading, "distance">[]): number | null {
  return list.length === 0 ? null : Math.min(...list.map((p) => p.distance));
}

/** Tasks ordered as the course shows them (sort order, then id). */
export function compareTasks(a: Pick<Task, "sortOrder" | "id">, b: Pick<Task, "sortOrder" | "id">): number {
  return a.sortOrder - b.sortOrder || a.id - b.id;
}

/** Live tasks of the same course that come before `taskId` (removed tasks skipped). */
export function earlierTasks(db: Reader, taskId: number): Task[] {
  const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task || task.courseId === null) return [];
  return db
    .select()
    .from(tasks)
    .where(eq(tasks.courseId, task.courseId))
    .all()
    .filter((t) => !t.removedAt && compareTasks(t, task) < 0)
    .sort(compareTasks);
}

function firstLine(text: string | null): string | null {
  const line = text?.split(/\r?\n/).find((l) => l.trim() !== "")?.trim();
  return line ? (line.length > 140 ? `${line.slice(0, 139)}…` : line) : null;
}

/**
 * Who graded each student on the earlier tasks of `taskId`'s course: current grades, plus allocations whose
 * Excel "Done" mark is set without a grade in the app, imported history, and (S46) allocations not graded yet — a
 * student still waiting for their grader on the previous task must not go to that grader again. Per student, in task order.
 */
export function priorGradings(db: Reader, taskId: number, studentIds?: number[]): Map<number, PriorGrading[]> {
  const out = new Map<number, PriorGrading[]>();
  // only the last three live tasks count (S27): further back is as if never graded
  const earlier = earlierTasks(db, taskId).slice(-ROTATION_REACH);
  if (earlier.length === 0 || studentIds?.length === 0) return out;
  const ids = earlier.map((t) => t.id);
  const order = new Map(earlier.map((t, i) => [t.id, i]));
  const title = new Map(earlier.map((t) => [t.id, t.title]));
  const names = new Map(db.select({ id: users.id, name: users.fullName }).from(users).all().map((u) => [u.id, u.name]));
  const scores = loadScores(db, ids);
  const wanted = studentIds ? new Set(studentIds) : null;
  const distance = (id: number) => earlier.length - (order.get(id) ?? 0);
  const add = (studentId: number, p: NewPrior) => {
    if (wanted && !wanted.has(studentId)) return;
    out.set(studentId, [...(out.get(studentId) ?? []), { ...p, distance: distance(p.taskId) } as PriorGrading]);
  };

  const gradeRows = db
    .select()
    .from(grades)
    .where(and(inArray(grades.taskId, ids), eq(grades.isCurrent, true)))
    .all();
  const graded = new Set<string>();
  for (const g of gradeRows) {
    graded.add(scoreKey(g.taskId, g.studentId));
    add(g.studentId, {
      by: "user",
      taskId: g.taskId,
      taskTitle: title.get(g.taskId) ?? "",
      graderId: g.graderId,
      graderName: names.get(g.graderId) ?? "Unknown",
      gradedAt: g.updatedAt,
      points: scores.get(scoreKey(g.taskId, g.studentId))?.final ?? g.points,
      commentFirstLine: firstLine(g.commentStudent),
    });
  }
  const done = db
    .select({ taskId: gradingMarks.taskId, studentId: gradingMarks.studentId, at: gradingMarks.updatedAt, graderId: allocations.graderId })
    .from(gradingMarks)
    .innerJoin(allocations, and(eq(allocations.taskId, gradingMarks.taskId), eq(allocations.studentId, gradingMarks.studentId)))
    .where(and(inArray(gradingMarks.taskId, ids), eq(gradingMarks.done, true)))
    .all();
  for (const m of done) {
    if (graded.has(scoreKey(m.taskId, m.studentId))) continue;
    add(m.studentId, {
      by: "user",
      taskId: m.taskId,
      taskTitle: title.get(m.taskId) ?? "",
      graderId: m.graderId,
      graderName: names.get(m.graderId) ?? "Unknown",
      gradedAt: m.at,
      points: null,
      commentFirstLine: null,
    });
  }
  addWorkbookHistory(db, ids, title, names, out, add);
  addSheetHistory(db, ids, title, names, out, add);
  // last: the workbook skips a task once any entry exists for it, and allocations would hide its clash rows
  addAllocationHistory(db, ids, title, names, out, add);
  for (const list of out.values()) list.sort((a, b) => (order.get(a.taskId) ?? 0) - (order.get(b.taskId) ?? 0));
  return out;
}

/**
 * Done workbook rows of graders who had no account at import time (`pending_allocations`). Rows still pending show
 * the Excel name; rows left behind when the name was claimed (clashes) count for the user who claimed it. Each task
 * and student counts once: an in-app grade or a done live allocation, already listed, wins over a workbook row.
 */
function addWorkbookHistory(
  db: Reader,
  taskIds: number[],
  title: Map<number, string>,
  names: Map<number, string>,
  out: Map<number, PriorGrading[]>,
  add: (studentId: number, p: NewPrior) => void,
): void {
  const rows = db
    .select({ p: pendingAllocations, g: pendingGraders, at: gradingMarks.updatedAt, comments: gradingMarks.comments })
    .from(pendingAllocations)
    .innerJoin(pendingGraders, eq(pendingGraders.id, pendingAllocations.pendingGraderId))
    .innerJoin(gradingMarks, and(eq(gradingMarks.taskId, pendingAllocations.taskId), eq(gradingMarks.studentId, pendingAllocations.studentId)))
    .where(and(inArray(pendingAllocations.taskId, taskIds), eq(gradingMarks.done, true)))
    .all();
  for (const { p, g, at, comments } of rows) {
    if ((out.get(p.studentId) ?? []).some((e) => e.taskId === p.taskId)) continue;
    const base = { taskId: p.taskId, taskTitle: title.get(p.taskId) ?? "", gradedAt: at, points: null, commentFirstLine: firstLine(comments), imported: "excel" as const };
    if (g.claimedBy === null) {
      add(p.studentId, { ...base, by: "pending", pendingGraderId: g.id, graderName: g.excelName });
      continue;
    }
    add(p.studentId, { ...base, by: "user", graderId: g.claimedBy, graderName: names.get(g.claimedBy) ?? g.excelName });
  }
}

/**
 * S26: gradings imported from a task's Google responses sheet. Every grader who graded the student counts (a regrade
 * by a second grader too), once per task; a grader only known as a sheet label is history, not rotation. Users and
 * pending graders are counted like the workbook's rows, and an entry already listed for the same task and grader wins.
 */
function addSheetHistory(
  db: Reader,
  taskIds: number[],
  title: Map<number, string>,
  names: Map<number, string>,
  out: Map<number, PriorGrading[]>,
  add: (studentId: number, p: NewPrior) => void,
): void {
  const rows = db
    .select({ s: sheetGradings, pendingName: pendingGraders.excelName, claimedBy: pendingGraders.claimedBy })
    .from(sheetGradings)
    .leftJoin(pendingGraders, eq(pendingGraders.id, sheetGradings.pendingGraderId))
    .where(inArray(sheetGradings.taskId, taskIds))
    .orderBy(sheetGradings.gradedAt)
    .all();
  const same = (e: PriorGrading, userId: number | null, pendingId: number | null) =>
    (userId !== null && e.by === "user" && e.graderId === userId) || (pendingId !== null && e.by === "pending" && e.pendingGraderId === pendingId);
  for (const { s, pendingName, claimedBy } of rows) {
    const userId = s.graderUserId ?? claimedBy ?? null;
    const pendingId = userId === null ? s.pendingGraderId : null;
    if (userId === null && pendingId === null) continue;
    if ((out.get(s.studentId) ?? []).some((e) => e.taskId === s.taskId && same(e, userId, pendingId))) continue;
    const base = { taskId: s.taskId, taskTitle: title.get(s.taskId) ?? "", gradedAt: s.gradedAt, points: s.grade, commentFirstLine: firstLine(s.commentStudent), imported: "responses_sheet" as const };
    if (userId !== null) add(s.studentId, { ...base, by: "user", graderId: userId, graderName: names.get(userId) ?? s.graderLabel });
    else add(s.studentId, { ...base, by: "pending", pendingGraderId: pendingId!, graderName: pendingName ?? s.graderLabel });
  }
}

/**
 * S46: students allocated on an earlier task and not graded there yet count for their grader too (`assigned`), once
 * per task. A student already graded on that task (by anyone: a grade, a Done mark, an imported row) is the grader's
 * history, not the current holder's: someone who took over a graded student did not grade them.
 */
function addAllocationHistory(
  db: Reader,
  taskIds: number[],
  title: Map<number, string>,
  names: Map<number, string>,
  out: Map<number, PriorGrading[]>,
  add: (studentId: number, p: NewPrior) => void,
): void {
  const rows = db
    .select({ taskId: allocations.taskId, studentId: allocations.studentId, graderId: allocations.graderId })
    .from(allocations)
    .where(inArray(allocations.taskId, taskIds))
    .all();
  for (const a of rows) {
    if ((out.get(a.studentId) ?? []).some((e) => e.taskId === a.taskId)) continue;
    add(a.studentId, {
      by: "user",
      taskId: a.taskId,
      taskTitle: title.get(a.taskId) ?? "",
      graderId: a.graderId,
      graderName: names.get(a.graderId) ?? "Unknown",
      gradedAt: null,
      points: null,
      commentFirstLine: null,
      assigned: true,
    });
  }
}

/**
 * Among `studentIds`, those with imported workbook rows of a grader who has not joined yet (unclaimed pending grader),
 * and those graders' names: the allocation board asks to invite them first so the rotation history is kept.
 */
export function unjoinedHistory(db: Reader, courseId: number, studentIds: number[]): { students: number; names: string[] } {
  if (studentIds.length === 0) return { students: 0, names: [] };
  const rows = db
    .select({ studentId: pendingAllocations.studentId, name: pendingGraders.excelName })
    .from(pendingAllocations)
    .innerJoin(pendingGraders, eq(pendingGraders.id, pendingAllocations.pendingGraderId))
    .where(and(eq(pendingGraders.courseId, courseId), isNull(pendingGraders.claimedBy), inArray(pendingAllocations.studentId, studentIds)))
    .all();
  return { students: new Set(rows.map((r) => r.studentId)).size, names: [...new Set(rows.map((r) => r.name))].sort((a, b) => a.localeCompare(b)) };
}

/** "Task 2, 3.1" — the chip text for a list of task titles (the "Task" prefix only once). */
export function taskListLabel(titles: string[]): string {
  return titles.map((t, i) => (i === 0 ? t : t.replace(/^Task\s+/i, ""))).join(", ");
}

/** The closest distance at which each user graded each student — what the distribution's repeat penalty reads. */
export function pairDistances(prior: Map<number, PriorGrading[]>): Map<number, Map<number, number>> {
  const out = new Map<number, Map<number, number>>();
  for (const [studentId, list] of prior) {
    const m = new Map<number, number>();
    for (const p of list) if (p.by === "user") m.set(p.graderId, Math.min(m.get(p.graderId) ?? Infinity, p.distance));
    out.set(studentId, m);
  }
  return out;
}
