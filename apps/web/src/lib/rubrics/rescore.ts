import { and, asc, eq, isNotNull, ne } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { grades, rubricVersions, students, taskRubric, tasks, users } from "@/lib/db/schema";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { type AnswerValue, own, type Rubric, rubricSchema, setOwn, unitsOf } from "./model";
import { roundPoints } from "./points";
import { markVersionGraded } from "./repo";
import { scoreRubric, validateAnswers } from "./scoring";

/**
 * Re-score existing grades after a sheet changed (PLAN §3 "Points"): grades given with an older version are
 * moved to the version now assigned to the task, their answers carried over only between questions whose
 * `keyNorm` is identical, and re-scored with the new points. A grade whose answers no longer fit (option
 * removed or renamed, new required question) "needs regrade" and is left alone.
 */

export interface GradeForRescore {
  id: number;
  answers: Readonly<Record<string, unknown>>;
  /** The score recorded with the grade; recomputed from the old version when missing. */
  points: number | null;
}

export type RescoreStatus = "ok" | "unchanged" | "needs_regrade";

export interface RescoreRow {
  gradeId: number;
  status: RescoreStatus;
  oldPoints: number;
  newPoints: number | null;
  delta: number | null;
  /** The answers re-keyed for the new version (what apply stores). */
  answers: Record<string, AnswerValue>;
  problems: string[];
}

/**
 * Answers given with `oldVersion`, re-keyed for `newVersion`: only between questions whose `keyNorm` is identical,
 * values kept as they are (they may no longer be options — `validateAnswers` says so).
 */
export function carryAnswers(oldVersion: Rubric, newVersion: Rubric, given: Readonly<Record<string, unknown>>): Record<string, AnswerValue> {
  const oldByNorm = new Map(unitsOf(oldVersion).map((u) => [u.keyNorm, u]));
  const answers: Record<string, AnswerValue> = {};
  for (const unit of unitsOf(newVersion)) {
    const from = oldByNorm.get(unit.keyNorm);
    const value = from ? own(given, from.key) : undefined;
    if (typeof value === "string" || (Array.isArray(value) && value.every((v) => typeof v === "string"))) setOwn(answers, unit.key, value as AnswerValue);
  }
  return answers;
}

/**
 * What a grade returned for a regrade with `newVersion` starts from (S51): the carried answers minus any that are not
 * an option of the new version any more, so the grader sees exactly what is left to answer.
 */
export function regradeAnswers(oldVersion: Rubric, newVersion: Rubric, given: Readonly<Record<string, unknown>>): Record<string, AnswerValue> {
  const answers = carryAnswers(oldVersion, newVersion, given);
  const invalid = new Set(validateAnswers(newVersion, answers).invalid.map((i) => i.key));
  return Object.fromEntries(Object.entries(answers).filter(([key]) => !invalid.has(key)));
}

/** Pure plan for grades that were all given with `oldVersion`. */
export function planRescore(oldVersion: Rubric, newVersion: Rubric, list: GradeForRescore[]): RescoreRow[] {
  const newUnits = unitsOf(newVersion);
  return list.map((g) => {
    const answers = carryAnswers(oldVersion, newVersion, g.answers);
    const oldPoints = g.points ?? scoreRubric(oldVersion, g.answers).points;
    const check = validateAnswers(newVersion, answers);
    const title = (key: string) => {
      const u = newUnits.find((x) => x.key === key);
      return u ? (u.row ? `${u.title} — ${u.row}` : u.title) : key;
    };
    const problems = [
      ...check.missing.map((m) => `No answer for “${title(m.key)}”`),
      ...check.invalid.map((i) => `Answer “${String(own(answers, i.key))}” is not an option of “${title(i.key)}” any more`),
    ];
    if (!check.ok) return { gradeId: g.id, status: "needs_regrade", oldPoints, newPoints: null, delta: null, answers, problems };
    const newPoints = scoreRubric(newVersion, answers).points;
    const delta = roundPoints(newPoints - oldPoints);
    return { gradeId: g.id, status: delta === 0 ? "unchanged" : "ok", oldPoints, newPoints, delta, answers, problems };
  });
}

export interface RescorePreviewRow extends RescoreRow {
  studentName: string;
  graderName: string;
  /** Version number the grade was given with. */
  fromVersion: number;
  fromVersionId: number;
}

export interface RescorePreview {
  taskId: number;
  taskTitle: string;
  versionId: number;
  version: number;
  rows: RescorePreviewRow[];
  /** S51: grades the reviewer accepted on their own (older) version — re-scoring leaves them as they are. */
  accepted: number;
}

type Reader = Pick<Db, "select">;

function load(db: Reader, versionId: number): { rubric: Rubric; version: number; status: string } {
  const row = db.select().from(rubricVersions).where(eq(rubricVersions.id, versionId)).get();
  if (!row) throw new DomainError("not_found", "Rubric version not found");
  return { rubric: { ...rubricSchema.parse(row.content), version: row.version, status: row.status }, version: row.version, status: row.status };
}

function plan(db: Reader, taskId: number, versionId: number): RescorePreview {
  const task = db.select({ title: tasks.title }).from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task) throw new DomainError("not_found", "Task not found");
  const assigned = db.select({ id: taskRubric.rubricVersionId }).from(taskRubric).where(eq(taskRubric.taskId, taskId)).get()?.id;
  if (assigned !== versionId) throw new DomainError("not_assigned", "Assign this version to the task before re-scoring its grades");
  const target = load(db, versionId);
  const current = db
    .select({ g: grades, studentName: students.fullName, graderName: users.fullName })
    .from(grades)
    .innerJoin(students, eq(students.id, grades.studentId))
    .innerJoin(users, eq(users.id, grades.graderId))
    .where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true), isNotNull(grades.rubricVersionId), ne(grades.rubricVersionId, versionId)))
    .orderBy(asc(students.fullName), asc(grades.id))
    .all();
  const versions = new Map<number, ReturnType<typeof load>>();
  const accepted = current.filter(({ g }) => g.olderSheet === "accepted").length;
  const rows: RescorePreviewRow[] = current.filter(({ g }) => g.olderSheet !== "accepted").map(({ g, studentName, graderName }) => {
    const fromId = g.rubricVersionId!;
    if (!versions.has(fromId)) versions.set(fromId, load(db, fromId));
    const from = versions.get(fromId)!;
    const [row] = planRescore(from.rubric, target.rubric, [{ id: g.id, answers: g.answers, points: g.points }]);
    return { ...row, studentName, graderName, fromVersion: from.version, fromVersionId: fromId };
  });
  return { taskId, taskTitle: task.title, versionId, version: target.version, rows, accepted };
}

/** What "Re-score existing grades with version n" would do — nothing is written. Admin only. */
export function previewRescore(db: Db, actor: Actor, input: { taskId: number; versionId: number }): RescorePreview {
  assertAdmin(db, actor);
  return plan(db, input.taskId, input.versionId);
}

/**
 * Apply the re-score in one transaction. Each fitting grade keeps its id and gets the new version, re-keyed
 * answers and new score; a non-current copy keeps the previous version and score as history; every grade
 * gets an audit entry with old/new. Grades needing a regrade are skipped. Idempotent.
 */
export function applyRescore(db: Db, actor: Actor, input: { taskId: number; versionId: number }, now: Date = new Date()): { applied: number; changed: number; skipped: number } {
  assertAdmin(db, actor);
  return db.transaction((tx) => {
    assertTaskWritable(tx, input.taskId);
    const preview = plan(tx, input.taskId, input.versionId);
    let applied = 0;
    let changed = 0;
    for (const row of preview.rows) {
      if (row.status === "needs_regrade") continue;
      const old = tx.select().from(grades).where(eq(grades.id, row.gradeId)).get()!;
      const history = tx
        .insert(grades)
        .values({ ...old, id: undefined, isCurrent: false, updatedAt: now })
        .returning({ id: grades.id })
        .get();
      tx.update(grades)
        .set({ answers: row.answers as Record<string, string>, points: row.newPoints, rubricVersionId: input.versionId, olderSheet: null, updatedAt: now })
        .where(eq(grades.id, row.gradeId))
        .run();
      audit(
        tx,
        {
          actorId: actor.id,
          action: "grade.rescore",
          target: `grade:${row.gradeId}`,
          meta: { gradeId: row.gradeId, taskId: input.taskId, fromVersionId: row.fromVersionId, toVersionId: input.versionId, oldPoints: row.oldPoints, newPoints: row.newPoints, historyGradeId: history.id },
        },
        now,
      );
      applied += 1;
      if (row.status === "ok") changed += 1;
    }
    if (applied > 0) markVersionGraded(tx, input.versionId, now);
    const skipped = preview.rows.length - applied;
    audit(tx, { actorId: actor.id, action: "rubric.rescore", target: `task:${input.taskId}`, meta: { versionId: input.versionId, applied, changed, skipped } }, now);
    return { applied, changed, skipped };
  });
}
