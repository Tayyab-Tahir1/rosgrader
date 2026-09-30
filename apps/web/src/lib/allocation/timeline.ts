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
  grades,
  gradingMarks,
  students,
  submissions,
  tasks,
  users,
} from "@/lib/db/schema";
import { loadScores, type ScoreRecord, scoreKey } from "@/lib/grades/repo";
import { isEffectivelyLate } from "@/lib/moodle/sync";
import { compareTasks } from "./rotation";

type Reader = Pick<Db, "select">;

export type TimelineEvent =
  | { kind: "submitted"; at: Date; late: boolean; status: string; extensionUntil: Date | null }
  | { kind: "assigned"; at: Date; grader: string; by: string | null; rotationConfirmed: boolean }
  | { kind: "dropped"; at: Date; grader: string; reason: string | null; resolved: { at: Date; to: string | null } | null }
  | { kind: "graded"; at: Date; grader: string; points: number | null }
  | { kind: "done_mark"; at: Date }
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
    if (mark?.done && !grade) events.push({ kind: "done_mark", at: mark.updatedAt });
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
      currentGrader: name(alloc?.graderId ?? grade?.graderId ?? null),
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
