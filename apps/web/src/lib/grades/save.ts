import { and, desc, eq } from "drizzle-orm";
import { assertStudentAccess } from "@/lib/allocation/access";
import { audit } from "@/lib/audit";
import { type Actor, AccessDeniedError, DomainError } from "@/lib/auth/types";
import { autoAnswersFor, preselected } from "@/lib/checker-client/auto-answers";
import type { Db } from "@/lib/db/db";
import { gradeDrafts, grades, type Grade, students, tasks, users } from "@/lib/db/schema";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { type Answers, own, type Rubric, type Unit, unitsOf } from "@/lib/rubrics/model";
import { getTaskRubricVersionId, getVersionForGrading, markVersionGraded } from "@/lib/rubrics/repo";
import { scoreRubric, validateAnswers } from "@/lib/rubrics/scoring";
import { sameAnswer } from "@/lib/rubrics/sheet";
import { syncLatePenalty } from "./adjustments";
import { currentAnalysis } from "./analysis";
import { taskSettingsOf } from "./settings";

type Reader = Pick<Db, "select">;

export const DRAFT_MAX_BYTES = 256 * 1024;

/** The task's assigned sheet (published / frozen). Throws when none is assigned. */
export function sheetFor(db: Db, actor: Actor, taskId: number): { versionId: number; rubric: Rubric } {
  const versionId = getTaskRubricVersionId(db, taskId);
  if (!versionId) throw new DomainError("no_sheet", "No grading sheet is assigned to this task yet (admin: Grading sheets → assign)");
  return { versionId, rubric: getVersionForGrading(db, actor, versionId) };
}

/** Units the app fills itself: the grader's code and the student's code. */
export function identityAnswers(rubric: Rubric, graderCode: string | null, studentCode: string | null): Answers {
  const out: Answers = {};
  for (const u of unitsOf(rubric)) {
    if (u.role === "grader_code" && graderCode) out[u.key] = identityValue(u, graderCode);
    if (u.role === "student_code" && studentCode) out[u.key] = identityValue(u, studentCode);
  }
  return out;
}

/** Dropdown identity items (Task 3.2) need one of their own options; pick the one that contains the code. */
function identityValue(u: Unit, code: string): string {
  if (u.options.length === 0) return code;
  return u.options.find((o) => o.label === code)?.label ?? u.options.find((o) => o.label.includes(code))?.label ?? code;
}

export interface SaveCounts {
  autoKept: number;
  edited: number;
  manual: number;
}

/** "27 auto kept · 3 edited · 2 answered manually" — against what the checker pre-selected. */
export function saveCounts(rubric: Rubric, answers: Answers, auto: Record<string, string>): SaveCounts {
  const counts = { autoKept: 0, edited: 0, manual: 0 };
  for (const u of unitsOf(rubric)) {
    if (u.options.length === 0) continue;
    const a = own(answers, u.key);
    if (a === undefined || (Array.isArray(a) && a.length === 0) || a === "") continue;
    const s = own(auto, u.key);
    if (s === undefined) counts.manual += 1;
    else if (sameAnswer(a, s)) counts.autoKept += 1;
    else counts.edited += 1;
  }
  return counts;
}

export interface SaveGradeInput {
  taskId: number;
  studentId: number;
  answers: Readonly<Record<string, unknown>>;
  /** The sheet version the grader filled in; must still be the task's assigned one. */
  rubricVersionId: number;
  /** Required to replace an existing grade (Edit & resubmit); appends a correction row to the sheet. */
  confirmResubmit?: boolean;
}

export interface SaveGradeResult {
  grade: Grade;
  points: number;
  counts: SaveCounts;
  resubmitted: boolean;
  /** The Google responses sheet should get a row (per-task toggle on and a sheet linked). */
  appendPending: boolean;
}

/**
 * Grade save — one transaction (S4 brief "Integration duties"): server-side `validateAnswers` on the posted
 * answers (identity codes are app-filled) → score with the task's assigned, published version (verified) →
 * `markVersionGraded` → grade row (auto answers + final answers + analysis run + version) → late penalty →
 * audit. The optional responses-sheet append runs afterwards (`appendGradeToSheet`).
 */
export function saveGrade(db: Db, actor: Actor, input: SaveGradeInput, now = new Date()): SaveGradeResult {
  return db.transaction((tx) => {
    const access = assertStudentAccess(tx, actor, input.taskId, input.studentId);
    if (access.via === "history") throw new AccessDeniedError("This student is no longer allocated to you — the earlier grade is read-only");
    assertTaskWritable(tx, input.taskId);
    const { versionId, rubric } = sheetFor(tx as Db, actor, input.taskId);
    if (versionId !== input.rubricVersionId) {
      throw new DomainError("sheet_changed", "The task's grading sheet changed while you were grading — reload to continue with the new sheet");
    }
    const user = access.user;
    const student = tx.select().from(students).where(eq(students.id, input.studentId)).get();
    if (!student) throw new DomainError("student_not_found", "Student not found");
    const identity = identityAnswers(rubric, user.graderCode, student.code);
    const identityUnits = unitsOf(rubric).filter((u) => u.role === "grader_code" || u.role === "student_code");
    if (identityUnits.some((u) => u.role === "grader_code") && !user.graderCode) {
      throw new DomainError("no_grader_code", "Set your grader code in your profile first — it goes on every grade");
    }
    // app-filled keys always win over anything posted for them
    const answers: Record<string, unknown> = { ...input.answers, ...identity };
    const check = validateAnswers(rubric, answers);
    if (!check.ok) {
      const parts = [
        ...check.missing.slice(0, 5).map((m) => `missing: ${m.row ? `${m.title} [${m.row}]` : m.title}`),
        ...check.invalid.slice(0, 5).map((i) => `${i.reason}: ${i.key}`),
      ];
      throw new DomainError("invalid_answers", `The grade cannot be saved — ${parts.join("; ")}${check.missing.length + check.invalid.length > 10 ? " …" : ""}`);
    }
    const final = answers as Answers;
    const score = scoreRubric(rubric, final);
    const units = unitsOf(rubric);
    const text = (role: string) => {
      const u = units.find((x) => x.role === role);
      const v = u ? own(final, u.key) : undefined;
      return typeof v === "string" && v.trim() ? v : null;
    };

    // What the checker pre-selected for this version, stored as "auto said" (measures checker agreement).
    const analysis = currentAnalysis(tx, input.taskId, input.studentId, now);
    const auto = analysis.state === "done" ? preselected(autoAnswersFor(analysis.report, sheetUnits(units)).byKey) : null;

    const existing = tx
      .select()
      .from(grades)
      .where(and(eq(grades.taskId, input.taskId), eq(grades.studentId, input.studentId), eq(grades.isCurrent, true)))
      .get();
    if (existing) {
      if (!input.confirmResubmit) throw new DomainError("already_submitted", "This student already has a submitted grade — use “Edit & resubmit”");
      if (user.role !== "admin" && existing.graderId !== user.id) throw new AccessDeniedError("Only the grader who submitted it or an admin can resubmit");
      tx.update(grades).set({ isCurrent: false, updatedAt: now }).where(eq(grades.id, existing.id)).run();
    }
    markVersionGraded(tx, versionId, now);
    const task = tx.select().from(tasks).where(eq(tasks.id, input.taskId)).get()!;
    const appendPending = taskSettingsOf(tx, input.taskId).appendToSheet && Boolean(task.responsesSheetId);
    const grade = tx
      .insert(grades)
      .values({
        taskId: input.taskId,
        studentId: input.studentId,
        graderId: user.id,
        answers: final as Record<string, string>,
        autoAnswers: auto,
        analysisRunId: analysis.state === "done" ? analysis.runId : null,
        commentStudent: text("student_comment"),
        commentTeachers: text("teacher_comment"),
        points: score.points,
        rubricVersionId: versionId,
        sheetStatus: appendPending ? "pending" : "none",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    tx.delete(gradeDrafts).where(and(eq(gradeDrafts.taskId, input.taskId), eq(gradeDrafts.studentId, input.studentId))).run();
    syncLatePenalty(tx, input.taskId, input.studentId, now);
    const counts = saveCounts(rubric, final, auto ?? {});
    audit(
      tx,
      {
        actorId: user.id,
        action: existing ? "grade.resubmit" : "grade.save",
        target: `task:${input.taskId}/student:${input.studentId}`,
        meta: { gradeId: grade.id, previous: existing?.id ?? null, points: score.points, rubricVersionId: versionId, ...counts },
      },
      now,
    );
    return { grade, points: score.points, counts, resubmitted: Boolean(existing), appendPending };
  });
}

/** Server-side autosave of an unfinished sheet (per grader × student); answers are stored as given. */
export function saveGradeDraft(db: Db, actor: Actor, taskId: number, studentId: number, answers: Answers, now = new Date()): void {
  const size = Buffer.byteLength(JSON.stringify(answers));
  if (size > DRAFT_MAX_BYTES) throw new DomainError("draft_too_large", "The draft is too large");
  db.transaction((tx) => {
    const access = assertStudentAccess(tx, actor, taskId, studentId);
    if (access.via === "history") throw new AccessDeniedError("Read-only");
    assertTaskWritable(tx, taskId);
    tx.insert(gradeDrafts)
      .values({ taskId, studentId, graderId: actor.id, answers, updatedAt: now })
      .onConflictDoUpdate({ target: [gradeDrafts.taskId, gradeDrafts.studentId, gradeDrafts.graderId], set: { answers, updatedAt: now } })
      .run();
  });
}

export function loadGradeDraft(db: Reader, actorId: number, taskId: number, studentId: number) {
  return db
    .select()
    .from(gradeDrafts)
    .where(and(eq(gradeDrafts.taskId, taskId), eq(gradeDrafts.studentId, studentId), eq(gradeDrafts.graderId, actorId)))
    .get();
}

/** The current grade with who submitted it (view mode's "Submitted by … · time · sheet row N"). */
export function currentGrade(db: Reader, taskId: number, studentId: number) {
  return db
    .select({ grade: grades, graderName: users.fullName })
    .from(grades)
    .innerJoin(users, eq(users.id, grades.graderId))
    .where(and(eq(grades.taskId, taskId), eq(grades.studentId, studentId), eq(grades.isCurrent, true)))
    .orderBy(desc(grades.id))
    .get();
}

/** Rubric units in the shape the checker mapping expects (option labels only). */
export function sheetUnits(units: Unit[]) {
  return units.map((u) => ({ key: u.key, keyNorm: u.keyNorm, options: u.options.map((o) => o.label) }));
}
