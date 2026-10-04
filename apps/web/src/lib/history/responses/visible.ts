import { and, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, courses, pendingGraders, sheetGradings, students, tasks, users } from "@/lib/db/schema";

/**
 * Who sees imported responses-sheet gradings (S26): admins see everything; a grader sees the past gradings of the
 * students allocated to them now (any task of an active course) and their own past gradings — with the grade, the
 * answers, the comment to the student and who graded, never the comment to the teachers. That field is left out here,
 * in the library, so no page can pass it to a grader by accident.
 */

type Reader = Pick<Db, "select">;

export const IMPORTED_LABEL = "Imported (responses sheet)";
/** What a grader sees instead of the sheet's email of a grader who has no account here. */
export const UNKNOWN_GRADER = "Another grader (not in the app)";

export interface PastGrading {
  id: number;
  taskId: number;
  taskTitle: string;
  studentId: number;
  studentName: string;
  graderName: string;
  gradedAt: Date;
  grade: number | null;
  answers: Record<string, string>;
  commentStudent: string | null;
  /** The latest grading of this student on this task (earlier ones are "earlier grading"). */
  latest: boolean;
  label: typeof IMPORTED_LABEL;
}

export type AdminPastGrading = PastGrading & { commentTeachers: string | null };
/** Internal: whether the grader is only the sheet's label (an email), which graders must not see; and the row's source. */
type Loaded = AdminPastGrading & { labelOnly: boolean; source: "upload" | "sheet" };
/** Where a listed grading came from: an uploaded .xlsx or a linked Google Sheet. */
export type Sourced<T> = T & { source: "upload" | "sheet" };

function isActiveAdmin(db: Reader, actor: Actor): boolean {
  const u = db.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, actor.id)).get();
  return !!u?.active && u.role === "admin";
}

function isActive(db: Reader, actor: Actor): boolean {
  return !!db.select({ active: users.active }).from(users).where(eq(users.id, actor.id)).get()?.active;
}

function load(db: Reader, where: SQL | undefined) {
  const rows = db
    .select({ s: sheetGradings, taskTitle: tasks.title, studentName: students.fullName, userName: users.fullName, pendingName: pendingGraders.excelName })
    .from(sheetGradings)
    .innerJoin(tasks, eq(tasks.id, sheetGradings.taskId))
    .innerJoin(students, eq(students.id, sheetGradings.studentId))
    .leftJoin(users, eq(users.id, sheetGradings.graderUserId))
    .leftJoin(pendingGraders, eq(pendingGraders.id, sheetGradings.pendingGraderId))
    .where(where)
    .orderBy(desc(sheetGradings.gradedAt), desc(sheetGradings.id))
    .all();
  if (rows.length === 0) return [];
  // "latest" over every row of the (task, student), not only the visible ones
  const pairs = rows.map((r) => `${r.s.taskId}|${r.s.studentId}`);
  const newest = new Map<string, number>();
  const all = db
    .select({ id: sheetGradings.id, taskId: sheetGradings.taskId, studentId: sheetGradings.studentId, at: sheetGradings.gradedAt })
    .from(sheetGradings)
    .where(inArray(sheetGradings.studentId, [...new Set(rows.map((r) => r.s.studentId))]))
    .orderBy(desc(sheetGradings.gradedAt), desc(sheetGradings.id))
    .all();
  for (const r of all) {
    const k = `${r.taskId}|${r.studentId}`;
    if (!newest.has(k)) newest.set(k, r.id);
  }
  return rows.map((r, i): Loaded => ({
    id: r.s.id,
    taskId: r.s.taskId,
    taskTitle: r.taskTitle,
    studentId: r.s.studentId,
    studentName: r.studentName,
    graderName: r.userName ?? r.pendingName ?? r.s.graderLabel,
    gradedAt: r.s.gradedAt,
    grade: r.s.grade,
    answers: r.s.answers,
    commentStudent: r.s.commentStudent,
    commentTeachers: r.s.commentTeachers,
    latest: newest.get(pairs[i]) === r.s.id,
    label: IMPORTED_LABEL,
    source: r.s.source,
    labelOnly: r.s.graderUserId === null && r.s.pendingGraderId === null,
  }));
}


/** The grader's copy: an explicit allow-list of fields, so the teachers' comment can never ride along, and no peer's email. */
const forGrader = (g: Loaded): PastGrading => ({
  id: g.id,
  taskId: g.taskId,
  taskTitle: g.taskTitle,
  studentId: g.studentId,
  studentName: g.studentName,
  graderName: g.labelOnly ? UNKNOWN_GRADER : g.graderName,
  gradedAt: g.gradedAt,
  grade: g.grade,
  answers: g.answers,
  commentStudent: g.commentStudent,
  latest: g.latest,
  label: g.label,
});

/** The admin's copy: the grader's fields plus the sheet's grader email and the teachers' comment. */
const forAdmin = (g: Loaded): AdminPastGrading => ({ ...forGrader(g), graderName: g.graderName, commentTeachers: g.commentTeachers });

/** Is `studentId` allocated to `userId` now, on a live task of an active course? */
function allocatedNow(db: Reader, userId: number, studentId: number): boolean {
  return !!db
    .select({ id: allocations.id })
    .from(allocations)
    .innerJoin(tasks, eq(tasks.id, allocations.taskId))
    .innerJoin(courses, eq(courses.id, tasks.courseId))
    .where(and(eq(allocations.graderId, userId), eq(allocations.studentId, studentId), isNull(tasks.removedAt), eq(courses.status, "active")))
    .get();
}

/** A student's imported past gradings, as `actor` may see them (empty when they may not). */
export function pastGradingsOfStudent(db: Reader, actor: Actor, studentId: number): (PastGrading | AdminPastGrading)[] {
  if (isActiveAdmin(db, actor)) return load(db, eq(sheetGradings.studentId, studentId)).map(forAdmin);
  if (!isActive(db, actor) || !allocatedNow(db, actor.id, studentId)) return [];
  return load(db, eq(sheetGradings.studentId, studentId)).map(forGrader);
}

/** "My past grading": the actor's own imported gradings (claimed pending graders' rows were moved to them). */
export function myPastGradings(db: Reader, actor: Actor): PastGrading[] {
  if (!isActive(db, actor)) return [];
  return load(db, eq(sheetGradings.graderUserId, actor.id)).map(forGrader);
}

/**
 * Every imported grading `actor` may list (S27): "mine" — their own, as in My queue → History; "all" — every grading of
 * `taskIds` (an admin's course summary; admins only, else an empty list).
 */
export function visiblePastGradings(db: Reader, actor: Actor, scope: "mine" | "all", taskIds: readonly number[]): Sourced<PastGrading | AdminPastGrading>[] {
  if (taskIds.length === 0) return [];
  const ofTasks = inArray(sheetGradings.taskId, [...taskIds]);
  if (scope === "all") return isActiveAdmin(db, actor) ? load(db, ofTasks).map((g) => ({ ...forAdmin(g), source: g.source })) : [];
  if (!isActive(db, actor)) return [];
  return load(db, and(eq(sheetGradings.graderUserId, actor.id), ofTasks)).map((g) => ({ ...forGrader(g), source: g.source }));
}
