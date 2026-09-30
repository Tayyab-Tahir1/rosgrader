import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { allocations, grades, gradingMarks, type Task, tasks, users } from "@/lib/db/schema";
import { loadScores, scoreKey } from "@/lib/grades/repo";

type Reader = Pick<Db, "select">;

/** Someone graded this student on an earlier task of the same course (PLAN §6 "Rotation"). */
export interface PriorGrading {
  taskId: number;
  taskTitle: string;
  graderId: number;
  graderName: string;
  gradedAt: Date | null;
  /** Final score (with adjustments / override); null for Excel-imported "done" marks without a grade. */
  points: number | null;
  /** First line of the comment to the student. */
  commentFirstLine: string | null;
}

/** Tasks ordered as the course shows them (sort order, then id). */
export function compareTasks(a: Pick<Task, "sortOrder" | "id">, b: Pick<Task, "sortOrder" | "id">): number {
  return a.sortOrder - b.sortOrder || a.id - b.id;
}

/** Tasks of the same course that come before `taskId`. */
export function earlierTasks(db: Reader, taskId: number): Task[] {
  const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task || task.courseId === null) return [];
  return db
    .select()
    .from(tasks)
    .where(eq(tasks.courseId, task.courseId))
    .all()
    .filter((t) => compareTasks(t, task) < 0)
    .sort(compareTasks);
}

function firstLine(text: string | null): string | null {
  const line = text?.split(/\r?\n/).find((l) => l.trim() !== "")?.trim();
  return line ? (line.length > 140 ? `${line.slice(0, 139)}…` : line) : null;
}

/**
 * Who graded each student on the earlier tasks of `taskId`'s course: current grades, plus allocations whose
 * Excel "Done" mark is set without a grade in the app. Per student, in task order.
 */
export function priorGradings(db: Reader, taskId: number, studentIds?: number[]): Map<number, PriorGrading[]> {
  const out = new Map<number, PriorGrading[]>();
  const earlier = earlierTasks(db, taskId);
  if (earlier.length === 0 || studentIds?.length === 0) return out;
  const ids = earlier.map((t) => t.id);
  const order = new Map(earlier.map((t, i) => [t.id, i]));
  const title = new Map(earlier.map((t) => [t.id, t.title]));
  const names = new Map(db.select({ id: users.id, name: users.fullName }).from(users).all().map((u) => [u.id, u.name]));
  const scores = loadScores(db, ids);
  const wanted = studentIds ? new Set(studentIds) : null;
  const add = (studentId: number, p: PriorGrading) => {
    if (wanted && !wanted.has(studentId)) return;
    out.set(studentId, [...(out.get(studentId) ?? []), p]);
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
      taskId: m.taskId,
      taskTitle: title.get(m.taskId) ?? "",
      graderId: m.graderId,
      graderName: names.get(m.graderId) ?? "Unknown",
      gradedAt: m.at,
      points: null,
      commentFirstLine: null,
    });
  }
  for (const list of out.values()) list.sort((a, b) => (order.get(a.taskId) ?? 0) - (order.get(b.taskId) ?? 0));
  return out;
}

/** "Task 2, 3.1" — the chip text for a list of task titles (the "Task" prefix only once). */
export function taskListLabel(titles: string[]): string {
  return titles.map((t, i) => (i === 0 ? t : t.replace(/^Task\s+/i, ""))).join(", ");
}

/** How many earlier tasks each grader graded each student — the distribution's repeat-pair cost. */
export function pairCounts(prior: Map<number, PriorGrading[]>): Map<number, Map<number, number>> {
  const out = new Map<number, Map<number, number>>();
  for (const [studentId, list] of prior) {
    const m = new Map<number, number>();
    for (const p of list) m.set(p.graderId, (m.get(p.graderId) ?? 0) + 1);
    out.set(studentId, m);
  }
  return out;
}
