import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { grades, rubricVersions, sheetGradings, students, users } from "@/lib/db/schema";
import { loadScores, type ScoreRecord, scoreKey } from "@/lib/grades/repo";
import { workbookDoneMarks } from "@/lib/history/responses/imported-done";
import { visiblePastGradings } from "@/lib/history/responses/visible";
import { reviewBucket } from "@/lib/review/state";
import { getTaskRubricVersionId } from "@/lib/rubrics/repo";
import { rubricSchema } from "@/lib/rubrics/model";
import { scoreRubric } from "@/lib/rubrics/scoring";
import { getSafetyMode } from "@/lib/safety/mode";
import { type HistorySource, type HistoryStatus, historyStatus } from "./status";

/**
 * Every past grading of a course's tasks that `actor` may list (S46), from all three places a grading lives:
 *   - app: the current grade of each (task, student) — "mine" is the actor's own, "all" (admins) everyone's. Test
 *     grades (saved in safe mode) are left out once the app is live and marked while it is not;
 *   - sheet / upload: imported responses-sheet rows, with visible.ts's rules (graders never see a peer's sheet email);
 *   - workbook: a grading-workbook Done mark (e.g. Task 3.2, graded before the app was used), attributed to whoever
 *     holds the student on the task, points from Moodle.
 * One grading per (task, student) is "latest" and feeds the numbers: the app grade, else the newest sheet row, else
 * the Done mark. A sheet row for work with an app grade stays listed as an earlier grading; a Done mark is dropped
 * once an app grade or a sheet row covers the student. The rows carry no comments or answers (details.ts has them).
 */

type Reader = Pick<Db, "select">;

export interface HistoryRow {
  /** `app:<gradeId>` · `sheet:<sheetGradingId>` · `excel:<taskId>:<studentId>` */
  key: string;
  taskId: number;
  studentId: number;
  studentName: string;
  graderName: string;
  gradedAt: Date;
  grade: number | null;
  /** False for an earlier grading of the same student and task. */
  latest: boolean;
  source: HistorySource;
  /** App grades only: where the grade sits in the review flow. */
  status: HistoryStatus | null;
  /** An app grade saved in safe mode (only listed while the app is not live). */
  isTest: boolean;
}

const pairKey = (taskId: number, studentId: number) => `${taskId}:${studentId}`;

function isActive(db: Reader, actor: Actor): boolean {
  return !!db.select({ active: users.active }).from(users).where(eq(users.id, actor.id)).get()?.active;
}

/** Current, not discarded app grades of `taskIds`; test grades only while the app is not live. */
function currentGrades(db: Reader, taskIds: readonly number[], live: boolean) {
  return db
    .select({
      id: grades.id,
      taskId: grades.taskId,
      studentId: grades.studentId,
      graderId: grades.graderId,
      reviewStatus: grades.reviewStatus,
      approvedFinal: grades.approvedFinal,
      approvedFeedbackHash: grades.approvedFeedbackHash,
      commentStudent: grades.commentStudent,
      publishedAt: grades.publishedAt,
      isTest: grades.isTest,
      createdAt: grades.createdAt,
    })
    .from(grades)
    .where(and(inArray(grades.taskId, [...taskIds]), eq(grades.isCurrent, true), isNull(grades.discardedAt)))
    .all()
    .filter((g) => !(live && g.isTest));
}

function names<T extends { id: number }>(rows: T[]): Map<number, T> {
  return new Map(rows.map((r) => [r.id, r]));
}

/** The rows `actor` may list for `taskIds` ("all": the caller has checked that `actor` is an admin). */
export function historyRows(db: Reader, actor: Actor, scope: "mine" | "all", taskIds: readonly number[]): HistoryRow[] {
  if (taskIds.length === 0 || !isActive(db, actor)) return [];
  const live = getSafetyMode(db).mode === "live";
  const current = currentGrades(db, taskIds, live);
  const appPairs = new Set(current.map((g) => pairKey(g.taskId, g.studentId)));
  const own = scope === "all" ? current : current.filter((g) => g.graderId === actor.id);

  const scores = own.length ? loadScores(db, [...taskIds]) : new Map<string, ScoreRecord>();
  const studentIds = [...new Set(own.map((g) => g.studentId))];
  const people = names(studentIds.length ? db.select({ id: students.id, name: students.fullName }).from(students).where(inArray(students.id, studentIds)).all() : []);
  const graderIds = [...new Set(own.map((g) => g.graderId))];
  const team = names(graderIds.length ? db.select({ id: users.id, name: users.fullName }).from(users).where(inArray(users.id, graderIds)).all() : []);
  const app: HistoryRow[] = own.map((g) => {
    const score = scores.get(scoreKey(g.taskId, g.studentId)) ?? null;
    return {
      key: `app:${g.id}`,
      taskId: g.taskId,
      studentId: g.studentId,
      studentName: people.get(g.studentId)?.name ?? `Student #${g.studentId}`,
      graderName: team.get(g.graderId)?.name ?? `User #${g.graderId}`,
      gradedAt: g.createdAt,
      grade: score?.final ?? null,
      latest: true,
      source: "app",
      status: historyStatus(reviewBucket(g, score), g.publishedAt),
      isTest: g.isTest,
    };
  });

  const sheet: HistoryRow[] = visiblePastGradings(db, actor, scope, taskIds).map((g) => ({
    key: `sheet:${g.id}`,
    taskId: g.taskId,
    studentId: g.studentId,
    studentName: g.studentName,
    graderName: g.graderName,
    gradedAt: g.gradedAt,
    grade: g.grade,
    // an app grade is the newer grading of the same work
    latest: g.latest && !appPairs.has(pairKey(g.taskId, g.studentId)),
    source: g.source,
    status: null,
    isTest: false,
  }));

  // a Done mark counts only where neither an app grade nor any sheet row (anyone's) covers the student
  const covered = new Set([
    ...appPairs,
    ...db
      .select({ taskId: sheetGradings.taskId, studentId: sheetGradings.studentId })
      .from(sheetGradings)
      .where(inArray(sheetGradings.taskId, [...taskIds]))
      .all()
      .map((s) => pairKey(s.taskId, s.studentId)),
  ]);
  const marks = workbookDoneMarks(db, taskIds, covered).filter((m) => scope === "all" || m.graderId === actor.id);
  const markStudents = [...new Set(marks.map((m) => m.studentId))];
  const markPeople = names(markStudents.length ? db.select({ id: students.id, name: students.fullName }).from(students).where(inArray(students.id, markStudents)).all() : []);
  const workbook: HistoryRow[] = marks.map((m) => ({
    key: `excel:${m.taskId}:${m.studentId}`,
    taskId: m.taskId,
    studentId: m.studentId,
    studentName: markPeople.get(m.studentId)?.name ?? `Student #${m.studentId}`,
    graderName: m.graderName,
    gradedAt: m.gradedAt,
    grade: m.grade,
    latest: true,
    source: "workbook",
    status: null,
    isTest: false,
  }));

  return [...app, ...sheet, ...workbook];
}

/** The best score of the rubric version each task is graded with now (null: none assigned, or it does not parse). */
export function rubricMaxima(db: Reader, taskIds: readonly number[]): Map<number, number | null> {
  const versionOf = new Map(taskIds.map((id) => [id, getTaskRubricVersionId(db, id)]));
  const versionIds = [...new Set([...versionOf.values()].filter((v): v is number => v !== null))];
  const contents = new Map(
    versionIds.length
      ? db
          .select({ id: rubricVersions.id, content: rubricVersions.content })
          .from(rubricVersions)
          .where(inArray(rubricVersions.id, versionIds))
          .all()
          .map((v) => {
            const parsed = rubricSchema.safeParse(v.content);
            return [v.id, parsed.success ? scoreRubric(parsed.data, {}).max : null] as const;
          })
      : [],
  );
  const out = new Map<number, number | null>();
  for (const id of taskIds) {
    const v = versionOf.get(id);
    const max = v === null || v === undefined ? null : (contents.get(v) ?? null);
    out.set(id, max !== null && max > 0 ? max : null);
  }
  return out;
}
