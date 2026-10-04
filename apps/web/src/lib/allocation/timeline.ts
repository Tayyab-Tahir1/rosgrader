import { and, desc, eq, like, or } from "drizzle-orm";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import {
  allocationDrops,
  allocations,
  auditLog,
  courses,
  courseStudents,
  externalGrades,
  grades,
  gradingMarks,
  pendingAllocations,
  pendingGraders,
  students,
  submissions,
  tasks,
  users,
} from "@/lib/db/schema";
import { loadScores, type ScoreRecord, scoreKey } from "@/lib/grades/repo";
import { isEffectivelyLate } from "@/lib/moodle/sync";
import { type AdminPastGrading, pastGradingsOfStudent } from "@/lib/history/responses/visible";
import { compareTasks } from "./rotation";

type Reader = Pick<Db, "select">;

export type TimelineEvent =
  | { kind: "submitted"; at: Date; late: boolean; status: string; extensionUntil: Date | null }
  | { kind: "assigned"; at: Date; grader: string; by: string | null; rotationConfirmed: boolean }
  | { kind: "dropped"; at: Date; grader: string; reason: string | null; resolved: { at: Date; to: string | null } | null }
  | { kind: "graded"; at: Date; grader: string; points: number | null }
  /** A workbook (or manual) Done / comment mark; `by` is the allocated grader or the workbook's pending grader. */
  | { kind: "mark"; at: Date; done: boolean; by: string | null; comments: string | null; imported: boolean }
  /** A grade given outside the app (history only, never published). */
  | { kind: "imported_grade"; at: Date; source: "moodle" | "excel"; grade: number | null; grader: string | null }
  | { kind: "sheet_grading"; at: Date; grade: number | null; grader: string; latest: boolean; commentStudent: string | null; commentTeachers: string | null }
  | { kind: "adjustment"; at: Date; points: number; reason: string; system: boolean }
  | { kind: "override"; at: Date; value: number; reason: string };

export interface TimelineTask {
  taskId: number;
  title: string;
  courseName: string;
  dueAt: Date | null;
  currentGrader: string | null;
  /** An open drop: the student waits in the Unassigned pool. */
  openDrop: { grader: string; at: Date; reason: string | null } | null;
  score: ScoreRecord | null;
  events: TimelineEvent[];
}

export interface StudentTimeline {
  student: { id: number; name: string; code: string | null; email: string | null; codeConflict: string | null };
  tasks: TimelineTask[];
  audit: { at: Date; action: string; actor: string | null; meta: Record<string, unknown> | null }[];
}

/** Everything that happened to one student, per task, across their courses (admin only). */
export function studentTimeline(db: Reader, actor: Actor, studentId: number): StudentTimeline {
  assertAdmin(db, actor);
  // admin-only page: every imported responses-sheet grading of the student, with the teachers' comment
  const sheet = pastGradingsOfStudent(db, actor, studentId) as AdminPastGrading[];
  const st = db.select().from(students).where(eq(students.id, studentId)).get();
  if (!st) throw new DomainError("student_not_found", "Student not found");
  const names = new Map(db.select({ id: users.id, name: users.fullName }).from(users).all().map((u) => [u.id, u.name]));
  const name = (id: number | null) => (id === null ? null : (names.get(id) ?? "Unknown"));
  const courseIds = db.select({ c: courseStudents.courseId }).from(courseStudents).where(eq(courseStudents.studentId, studentId)).all().map((r) => r.c);
  const courseNames = new Map(db.select().from(courses).all().map((c) => [c.id, c.name]));
  const taskList = db
    .select()
    .from(tasks)
    .all()
    .filter((t) => t.courseId !== null && courseIds.includes(t.courseId))
    .sort((a, b) => (a.courseId ?? 0) - (b.courseId ?? 0) || compareTasks(a, b));
  const scores = loadScores(
    db,
    taskList.map((t) => t.id),
  );

  const out: TimelineTask[] = taskList.map((t) => {
    const events: TimelineEvent[] = [];
    const sub = db.select().from(submissions).where(and(eq(submissions.taskId, t.id), eq(submissions.studentId, studentId))).get();
    if (sub && sub.timemodified && sub.status !== "new") {
      events.push({ kind: "submitted", at: sub.timemodified, late: isEffectivelyLate(sub), status: sub.status, extensionUntil: sub.extensionUntil });
    }
    const alloc = db.select().from(allocations).where(and(eq(allocations.taskId, t.id), eq(allocations.studentId, studentId))).get();
    if (alloc) {
      events.push({ kind: "assigned", at: alloc.assignedAt, grader: name(alloc.graderId)!, by: name(alloc.assignedBy), rotationConfirmed: alloc.overrideConfirmed });
    }
    const drops = db.select().from(allocationDrops).where(and(eq(allocationDrops.taskId, t.id), eq(allocationDrops.studentId, studentId))).all();
    for (const d of drops) {
      events.push({
        kind: "dropped",
        at: d.droppedAt,
        grader: name(d.graderId)!,
        reason: d.reason,
        resolved: d.resolvedAt ? { at: d.resolvedAt, to: name(d.resolvedTo) } : null,
      });
    }
    const grade = db
      .select()
      .from(grades)
      .where(and(eq(grades.taskId, t.id), eq(grades.studentId, studentId), eq(grades.isCurrent, true)))
      .get();
    if (grade) events.push({ kind: "graded", at: grade.updatedAt, grader: name(grade.graderId)!, points: grade.points });
    const mark = db.select().from(gradingMarks).where(and(eq(gradingMarks.taskId, t.id), eq(gradingMarks.studentId, studentId))).get();
    const pending = db
      .select({ name: pendingGraders.excelName, claimedBy: pendingGraders.claimedBy })
      .from(pendingAllocations)
      .innerJoin(pendingGraders, eq(pendingGraders.id, pendingAllocations.pendingGraderId))
      .where(and(eq(pendingAllocations.taskId, t.id), eq(pendingAllocations.studentId, studentId)))
      .get();
    const markedBy = pending && pending.claimedBy === null ? pending.name : name(alloc?.graderId ?? pending?.claimedBy ?? null);
    if (mark && ((mark.done && !grade) || mark.comments)) {
      events.push({ kind: "mark", at: mark.updatedAt, done: mark.done && !grade, by: markedBy, comments: mark.comments, imported: mark.source === "excel" });
    }
    const external = db.select().from(externalGrades).where(and(eq(externalGrades.taskId, t.id), eq(externalGrades.studentId, studentId))).all();
    for (const x of external) {
      events.push({ kind: "imported_grade", at: x.gradedAt ?? x.importedAt, source: x.source, grade: x.grade, grader: x.graderLabel });
    }
    for (const g of sheet.filter((x) => x.taskId === t.id)) {
      events.push({ kind: "sheet_grading", at: g.gradedAt, grade: g.grade, grader: g.graderName, latest: g.latest, commentStudent: g.commentStudent, commentTeachers: g.commentTeachers });
    }
    const score = scores.get(scoreKey(t.id, studentId)) ?? null;
    for (const a of score?.adjustments ?? []) events.push({ kind: "adjustment", at: a.createdAt, points: a.points, reason: a.reason, system: a.kind === "late_penalty" });
    if (score?.override) events.push({ kind: "override", at: score.override.createdAt, value: score.override.value, reason: score.override.reason });
    events.sort((a, b) => a.at.getTime() - b.at.getTime());
    const open = alloc ? undefined : drops.find((d) => !d.resolvedAt);
    return {
      taskId: t.id,
      title: t.title,
      courseName: courseNames.get(t.courseId!) ?? "",
      dueAt: t.dueAt,
      currentGrader: name(alloc?.graderId ?? grade?.graderId ?? null) ?? (pending && pending.claimedBy === null ? `${pending.name} (no account yet)` : null),
      openDrop: open ? { grader: name(open.graderId)!, at: open.droppedAt, reason: open.reason } : null,
      score,
      events,
    };
  });

  const auditRows = db
    .select({ at: auditLog.at, action: auditLog.action, actor: users.fullName, meta: auditLog.meta })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorId))
    .where(or(like(auditLog.target, `%/student:${studentId}`), eq(auditLog.target, `student:${studentId}`)))
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(100)
    .all();

  return {
    student: { id: st.id, name: st.fullName, code: st.code, email: st.email, codeConflict: st.codeConflict },
    tasks: out,
    audit: auditRows,
  };
}

/** One-line text for the imported-history events: "Marked done by Dimitris (imported workbook) — “…”". */
export function describeEvent(e: TimelineEvent): string | null {
  if (e.kind === "mark") {
    const what = e.done ? "Marked done" : "Comment";
    const by = e.by ? ` by ${e.by}` : "";
    const origin = e.imported ? " (imported workbook)" : "";
    return `${what}${by}${origin}${e.comments ? ` — “${e.comments}”` : ""}`;
  }
  if (e.kind === "sheet_grading") {
    return `Imported (responses sheet): ${e.grade === null ? "no grade" : e.grade} by ${e.grader}${e.latest ? "" : " — earlier grading"}`;
  }
  if (e.kind === "imported_grade") {
    const label = e.source === "moodle" ? "Imported (Moodle)" : "Imported (workbook)";
    return `${label}: ${e.grade === null ? "no grade" : e.grade}${e.grader ? ` by ${e.grader}` : ""}`;
  }
  return null;
}
