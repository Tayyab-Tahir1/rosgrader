import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courseStudents, externalGrades, publishLog, students, tasks } from "@/lib/db/schema";
import type { MoodleClient } from "./client";
import { assertCourseWritable } from "./course-guard";

export interface GradeHistoryDeps {
  db: Db;
  moodle: MoodleClient;
}

export interface GradeHistoryResult {
  created: number;
  updated: number;
  unchanged: number;
  /**
   * Moodle rows without a real grade (-1 / blank), for users not enrolled in the course here, or that are the app's
   * own published grade (not history).
   */
  skipped: number;
  /** Stored history Moodle no longer returns (cleared there) or that turned out to be the app's own published grade. */
  removed: number;
}

interface Latest {
  grade: number;
  grader: number | null;
  at: number | null;
}

/** Moodle writes "-1.00000" (or nothing) for "not graded". */
function realGrade(raw: string | undefined): number | null {
  const n = raw === undefined ? NaN : Number.parseFloat(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Moodle's grader id, as a display label only: it is never resolved to an app user. */
function graderLabel(grader: number | null): string | null {
  return grader !== null && grader > 0 ? `Moodle user #${grader}` : null;
}

/**
 * Import the course's existing Moodle grades as history (`external_grades`, source `moodle`) through the read-only
 * `mod_assign_get_grades`. History only: these rows are never published, re-sent, or turned into app grades, and
 * nothing here can write to Moodle. Idempotent (one row per task, student and source, rewritten only on change).
 * Admin only; archived courses are refused. Network first, then one transaction.
 */
export async function importMoodleGradeHistory(
  deps: GradeHistoryDeps,
  actor: Actor,
  courseId: number,
  token: string,
  now: Date = new Date(),
  /** S39: the hourly background pull (audited only when something changed). */
  opts: { automatic?: boolean } = {},
): Promise<GradeHistoryResult> {
  const { db } = deps;
  assertAdmin(db, actor);
  assertCourseWritable(db, courseId);
  const courseTasks = db
    .select({ id: tasks.id, assignId: tasks.assignId })
    .from(tasks)
    .where(and(eq(tasks.courseId, courseId), isNotNull(tasks.assignId), isNull(tasks.removedAt)))
    .all();
  const result: GradeHistoryResult = { created: 0, updated: 0, unchanged: 0, skipped: 0, removed: 0 };
  if (courseTasks.length === 0) return result;
  const response = await deps.moodle.getGrades(courseTasks.map((t) => t.assignId!), token);

  return db.transaction((tx) => {
    assertAdmin(tx, actor);
    assertCourseWritable(tx, courseId);
    const taskByAssign = new Map(courseTasks.map((t) => [t.assignId!, t.id]));
    const roster = tx
      .select({ id: students.id, moodleUserId: students.moodleUserId })
      .from(courseStudents)
      .innerJoin(students, eq(students.id, courseStudents.studentId))
      .where(eq(courseStudents.courseId, courseId))
      .all();
    const studentByMoodle = new Map(roster.filter((s) => s.moodleUserId !== null).map((s) => [s.moodleUserId!, s.id]));

    const latest = new Map<string, Latest & { taskId: number; studentId: number }>();
    for (const a of response.assignments) {
      const taskId = taskByAssign.get(a.assignmentid);
      if (taskId === undefined) continue;
      for (const g of a.grades ?? []) {
        const studentId = studentByMoodle.get(g.userid);
        const grade = realGrade(g.grade);
        if (studentId === undefined || grade === null) {
          result.skipped += 1;
          continue;
        }
        const key = `${taskId}:${studentId}`;
        const prev = latest.get(key);
        if (!prev || (g.timemodified ?? 0) >= (prev.at ?? 0)) {
          latest.set(key, { taskId, studentId, grade, grader: g.grader ?? null, at: g.timemodified ?? null });
        }
      }
    }

    const existing = tx
      .select()
      .from(externalGrades)
      .where(and(eq(externalGrades.source, "moodle"), inArray(externalGrades.taskId, courseTasks.map((t) => t.id))))
      .all();
    const stored = new Map(existing.map((e) => [`${e.taskId}:${e.studentId}`, e]));
    // grades the app itself sent to Moodle come back from it: they are the app's grades, not earlier history
    const published = new Map<string, number[]>();
    for (const p of tx
      .select({ taskId: publishLog.taskId, studentId: publishLog.studentId, score: publishLog.score })
      .from(publishLog)
      .where(and(inArray(publishLog.taskId, courseTasks.map((t) => t.id)), eq(publishLog.status, "sent"), eq(publishLog.dryRun, false)))
      .all()) {
      const key = `${p.taskId}:${p.studentId}`;
      published.set(key, [...(published.get(key) ?? []), p.score]);
    }
    const kept = new Set<string>();
    for (const [key, l] of latest) {
      if ((published.get(key) ?? []).some((score) => Math.abs(score - l.grade) < 1e-9)) {
        result.skipped += 1;
        continue;
      }
      kept.add(key);
      const values = { grade: l.grade, graderLabel: graderLabel(l.grader), gradedAt: l.at === null ? null : new Date(l.at * 1000) };
      const cur = stored.get(key);
      if (cur && cur.grade === values.grade && cur.graderLabel === values.graderLabel && cur.gradedAt?.getTime() === values.gradedAt?.getTime()) {
        result.unchanged += 1;
        continue;
      }
      tx.insert(externalGrades)
        .values({ taskId: l.taskId, studentId: l.studentId, source: "moodle", ...values, importedAt: now })
        .onConflictDoUpdate({ target: [externalGrades.taskId, externalGrades.studentId, externalGrades.source], set: { ...values, importedAt: now } })
        .run();
      if (cur) result.updated += 1;
      else result.created += 1;
    }
    // only for assignments Moodle answered for: a task missing from the reply says nothing about its grades
    const answered = new Set(
      response.assignments.filter((a) => Array.isArray(a.grades)).map((a) => taskByAssign.get(a.assignmentid)).filter((id) => id !== undefined),
    );
    for (const e of existing) {
      if (!answered.has(e.taskId) || kept.has(`${e.taskId}:${e.studentId}`)) continue;
      tx.delete(externalGrades).where(eq(externalGrades.id, e.id)).run();
      result.removed += 1;
    }
    if (!opts.automatic || result.created + result.updated + result.removed > 0) {
      audit(tx, { actorId: actor.id, action: "history.moodle_import", target: `course:${courseId}`, meta: { ...result, ...(opts.automatic ? { automatic: true } : {}) } }, now);
    }
    return result;
  });
}
