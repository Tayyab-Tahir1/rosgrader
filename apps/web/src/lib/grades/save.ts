import { and, desc, eq, ne } from "drizzle-orm";
import { assertStudentAccess } from "@/lib/allocation/access";
import { assertRotationConfirmed } from "@/lib/allocation/drops";
import { audit } from "@/lib/audit";
import { type Actor, AccessDeniedError, DomainError } from "@/lib/auth/types";
import { autoAnswersFor, preselected, type SheetUnitRef } from "@/lib/checker-client/auto-answers";
import type { Db } from "@/lib/db/db";
import { gradeDrafts, grades, type Grade, rubricVersions, students, tasks, users } from "@/lib/db/schema";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { normalizeCode } from "@/lib/moodle/student-code";
import { type Answers, own, type Rubric, type Unit, unitsOf } from "@/lib/rubrics/model";
import { getSafetyMode } from "@/lib/safety/mode";
import { getTaskRubricVersionId, getVersionForGrading, markVersionGraded } from "@/lib/rubrics/repo";
import { scoreRubric, validateAnswers } from "@/lib/rubrics/scoring";
import { sameAnswer } from "@/lib/rubrics/sheet";
import { syncLatePenalty } from "./adjustments";
import { currentAnalysis } from "./analysis";
import { taskSettingsOf } from "./settings";

type Reader = Pick<Db, "select">;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const DRAFT_MAX_BYTES = 256 * 1024;

/** Who the grade is filed under: their code, and their name for a sheet whose Grader item lists names. */
export interface IdentityGrader {
  graderCode: string | null;
  fullName: string | null;
}

/** Units the app fills itself: the grader's code (or name option) and the student's code. */
export function identityAnswers(rubric: Rubric, grader: IdentityGrader | null, studentCode: string | null): Answers {
  const out: Answers = {};
  for (const u of unitsOf(rubric)) {
    const value = u.role === "grader_code" ? graderValue(u, grader) : u.role === "student_code" && studentCode ? identityValue(u, studentCode) : null;
    if (value) out[u.key] = value;
  }
  return out;
}

const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const fold = (s: string) => s.normalize("NFKC").trim().toLocaleLowerCase("et");

/** A label's six-digit runs: `900001IASM` → 900001 (a matriculation number keeps its code as the leading digits). */
const sixDigitRuns = (label: string): string[] => label.match(/(?<!\d)\d{6}(?!\d)/g) ?? [];

/**
 * The one option that is the code, else the one label that holds it as a whole word ("900001 — Jane Doe") or as its
 * six digits with letters attached (S44: "900001IASM"). Two such labels are ambiguous: none is guessed.
 */
function codeOption(u: Unit, code: string): string | null {
  const exact = u.options.find((o) => o.label.trim() === code);
  if (exact) return exact.label;
  const holding = u.options.filter((o) => words(o.label).includes(code) || sixDigitRuns(o.label).includes(code));
  return holding.length === 1 ? holding[0].label : null;
}

/** The one option that is the grader's full name, else the one that is a single word of it ("Tayyab"). */
function nameOption(u: Unit, fullName: string | null): string | null {
  if (!fullName?.trim()) return null;
  const full = u.options.filter((o) => fold(o.label) === fold(fullName));
  if (full.length === 1) return full[0].label;
  const parts = new Set(words(fullName).map(fold));
  const part = u.options.filter((o) => parts.has(fold(o.label)));
  return part.length === 1 ? part[0].label : null;
}

/**
 * Dropdown identity items need one of their own options. Anything unmatched stays the bare code, which
 * `validateAnswers` then refuses as an unknown option rather than filing the grade under a look-alike.
 */
function identityValue(u: Unit, code: string): string {
  return u.options.length === 0 ? code : (codeOption(u, code) ?? code);
}

/**
 * S44: the value a grade's Student item is filed with. The app fills it from the student's record, which the form's
 * list may lack (a late enrolment); the grader may correct it, or type it when the record has none. A correction is
 * one of the list's options holding one code, or six digits — never a code another student holds, nor one already on
 * another student's grade for this task. Returns the item's value — the list's own option for the code when it has
 * one — and the code it stands for.
 */
function studentCodeValue(tx: Reader, taskId: number, u: Unit, posted: unknown, student: Pick<typeof students.$inferSelect, "id" | "code">): { value: string; code: string | null } {
  const typed = typeof posted === "string" ? posted.trim() : "";
  const option = typed === "" ? undefined : u.options.find((o) => o.label.trim() === typed);
  let value: string;
  let code: string | null;
  if (typed === "") {
    if (!student.code) throw new DomainError("no_student_code", "This student has no code on record — type it in the Student field, or use Get from Moodle");
    code = student.code;
    value = identityValue(u, code);
  } else if (option) {
    value = option.label;
    const runs = [...new Set(sixDigitRuns(typed))];
    code = runs.length === 1 ? runs[0] : null;
    // a label that isn't one student's code goes on a grade only as the app's own pick for the record's code
    if (code === null && (!student.code || value !== identityValue(u, student.code))) {
      throw new DomainError("invalid_student_code", `“${typed.slice(0, 20)}” isn't one student's code — pick or type the student's own (Student field)`);
    }
  } else if (typed === student.code) {
    code = student.code;
    value = identityValue(u, code);
  } else {
    code = normalizeCode(typed);
    if (!code) throw new DomainError("invalid_student_code", `“${typed.slice(0, 20)}” isn't a student code — a code is six digits (Student field)`);
    value = identityValue(u, code);
  }
  if (code && code !== student.code) {
    const holder = tx.select({ id: students.id }).from(students).where(eq(students.code, code)).get();
    if (holder && holder.id !== student.id) throw new DomainError("student_code_taken", `Code ${code} belongs to another student — check the Student field`);
    const filedElsewhere = tx
      .select({ answers: grades.answers })
      .from(grades)
      .where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true), ne(grades.studentId, student.id)))
      .all()
      .some((g) => {
        const v = own(g.answers, u.key);
        return typeof v === "string" && (v.trim() === code || sixDigitRuns(v).includes(code));
      });
    if (filedElsewhere) throw new DomainError("student_code_taken", `Code ${code} is already on another student's grade for this task — check the Student field`);
  }
  return { value, code };
}

/** S35: a Grader dropdown may list codes or names (Task 3.2 lists first names); a text item takes the code. */
function graderValue(u: Unit, grader: IdentityGrader | null): string | null {
  if (!grader) return null;
  if (u.options.length === 0) return grader.graderCode;
  return (grader.graderCode ? codeOption(u, grader.graderCode) : null) ?? nameOption(u, grader.fullName) ?? grader.graderCode;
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
  /** The task appends to the Google responses sheet: the row goes out once the reviewing admin approves this grade. */
  appendPending: boolean;
}

/**
 * Grade save — one transaction (S4 brief "Integration duties"): server-side `validateAnswers` on the posted
 * answers (identity codes are app-filled) → score with the task's assigned, published version (verified) →
 * `markVersionGraded` → grade row (auto answers + final answers + analysis run + version) → late penalty →
 * audit. The optional responses-sheet append runs afterwards (`appendGradeToSheet`).
 */
export function saveGrade(db: Db, actor: Actor, input: SaveGradeInput, now = new Date()): SaveGradeResult {
  return db.transaction((tx) => saveGradeIn(tx, actor, input, now));
}

export interface SaveGradeOptions {
  /** The reviewer saving through "Edit and approve": recorded on the new version (the grader stays the grader). */
  editedBy?: number;
}

/** `saveGrade` inside the caller's transaction (the reviewer's "Edit and approve" approves in the same one). */
export function saveGradeIn(tx: Tx, actor: Actor, input: SaveGradeInput, now = new Date(), opts: SaveGradeOptions = {}): SaveGradeResult {
  {
    const access = assertStudentAccess(tx, actor, input.taskId, input.studentId);
    if (access.via === "history") throw new AccessDeniedError("This student is no longer allocated to you — the earlier grade is read-only");
    assertTaskWritable(tx, input.taskId);
    const user = access.user;
    const existing = tx
      .select()
      .from(grades)
      .where(and(eq(grades.taskId, input.taskId), eq(grades.studentId, input.studentId), eq(grades.isCurrent, true)))
      .get();
    if (existing) {
      if (!input.confirmResubmit) throw new DomainError("already_submitted", "This student already has a submitted grade — use “Edit & resubmit”");
      if (user.role !== "admin" && existing.graderId !== user.id) throw new AccessDeniedError("Only the grader who submitted it or an admin can resubmit");
    } else {
      assertRotationConfirmed(tx, user.id, input.taskId, input.studentId);
    }
    // A resubmit may keep the version the grade was made with (the page shows that one), or move to the
    // task's assigned version; a first grade always uses the assigned one.
    const assigned = getTaskRubricVersionId(tx, input.taskId);
    // S51: a grade the reviewer returned for a regrade with the current sheet can't keep its older version
    const keepsOwn = existing?.rubricVersionId && input.rubricVersionId === existing.rubricVersionId && !(existing.olderSheet === "regrade" && existing.reviewStatus === "returned");
    const versionId = keepsOwn ? existing!.rubricVersionId : assigned;
    if (!versionId) throw new DomainError("no_sheet", "No grading sheet is assigned to this task yet (admin: Grading sheets → assign)");
    if (versionId !== input.rubricVersionId) {
      throw new DomainError("sheet_changed", "The task's grading sheet changed while you were grading — reload to continue with the new sheet");
    }
    const rubric = getVersionForGrading(tx as Db, actor, versionId);
    const student = tx.select().from(students).where(eq(students.id, input.studentId)).get();
    if (!student) throw new DomainError("student_not_found", "Student not found");
    // The grade stays the original grader's when an admin corrects it: their code goes on the row (and on the
    // correction row in the responses sheet); the admin is recorded in the audit.
    const grader = existing && existing.graderId !== user.id ? tx.select().from(users).where(eq(users.id, existing.graderId)).get() : user;
    if (!grader) throw new DomainError("grader_not_found", "The grader of this grade no longer exists");
    const identityUnits = unitsOf(rubric).filter((u) => u.role === "grader_code" || u.role === "student_code");
    const identity = identityAnswers(rubric, grader, student.code);
    for (const u of identityUnits.filter((x) => x.role === "grader_code")) {
      const value = own(identity, u.key);
      if (value === undefined) {
        throw new DomainError(
          "no_grader_code",
          grader.id === user.id ? "Set your grader code in your profile first — it goes on every grade" : `${grader.fullName} has no grader code — set it under Graders first`,
        );
      }
      if (u.options.length > 0 && !u.options.some((o) => o.label === value)) {
        throw new DomainError(
          "grader_not_on_sheet",
          `${grader.id === user.id ? "You aren't" : `${grader.fullName} isn't`} on this sheet's “${u.title}” list — an admin can add the name under Grading sheets`,
        );
      }
    }
    // App-filled keys: whatever was posted for them is dropped, then the app's values go in — except the Student item,
    // which the grader may correct (S44); the student's record itself is left as it is
    const answers: Record<string, unknown> = { ...input.answers };
    for (const u of identityUnits) delete answers[u.key];
    Object.assign(answers, identity);
    // audited when it isn't the record's code, or differs from the grade it replaces
    const studentCodes: { record: string | null; filed: string; previous?: string | null }[] = [];
    for (const u of identityUnits.filter((x) => x.role === "student_code")) {
      const filed = studentCodeValue(tx, input.taskId, u, own(input.answers, u.key), student);
      answers[u.key] = filed.value;
      const before = existing ? own(existing.answers, u.key) : undefined;
      const previous = typeof before === "string" ? before : null;
      if (filed.code !== student.code || (existing && previous !== filed.value)) {
        studentCodes.push({ record: student.code, filed: filed.value, ...(existing ? { previous } : {}) });
      }
    }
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

    if (existing) tx.update(grades).set({ isCurrent: false, updatedAt: now }).where(eq(grades.id, existing.id)).run();
    markVersionGraded(tx, versionId, now);
    const task = tx.select().from(tasks).where(eq(tasks.id, input.taskId)).get()!;
    const appendPending = taskSettingsOf(tx, input.taskId).appendToSheet && Boolean(task.responsesSheetId);
    const grade = tx
      .insert(grades)
      .values({
        taskId: input.taskId,
        studentId: input.studentId,
        graderId: grader.id,
        answers: final as Record<string, string>,
        autoAnswers: auto,
        analysisRunId: analysis.state === "done" ? analysis.runId : null,
        commentStudent: text("student_comment"),
        commentTeachers: text("teacher_comment"),
        points: score.points,
        rubricVersionId: versionId,
        supersededGradeId: existing?.id ?? null,
        // a new version is always submitted for review; an earlier approval is remembered, so a later difference
        // shows as "changed after approval"
        reviewStatus: "submitted",
        approvedFinal: existing?.approvedFinal ?? null,
        approvedCommentHash: existing?.approvedFinal !== null && existing?.approvedFinal !== undefined ? existing.approvedCommentHash : null,
        reviewedBy: existing?.approvedFinal !== null && existing?.approvedFinal !== undefined ? existing.reviewedBy : null,
        reviewedAt: existing?.approvedFinal !== null && existing?.approvedFinal !== undefined ? existing.reviewedAt : null,
        editedBy: opts.editedBy ?? null,
        sheetStatus: appendPending ? "pending" : "none",
        // saved while safe mode is on = a test grade: never published, never appended to a real sheet
        isTest: getSafetyMode(tx).mode === "safe",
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
        meta: {
          gradeId: grade.id,
          previous: existing?.id ?? null,
          graderId: grader.id,
          points: score.points,
          rubricVersionId: versionId,
          ...counts,
          ...(studentCodes.length > 0 ? { studentCode: studentCodes[0] } : {}),
        },
      },
      now,
    );
    return { grade, points: score.points, counts, resubmitted: Boolean(existing), appendPending };
  }
}

/** Server-side autosave of an unfinished sheet (per grader × student); answers are stored as given. */
export function saveGradeDraft(db: Db, actor: Actor, taskId: number, studentId: number, answers: unknown, now = new Date()): void {
  if (!isDraftShape(answers)) throw new DomainError("invalid_draft", "The draft could not be saved (unexpected answers)");
  const size = Buffer.byteLength(JSON.stringify(answers));
  if (size > DRAFT_MAX_BYTES) throw new DomainError("draft_too_large", "The draft is too large");
  db.transaction((tx) => {
    const access = assertStudentAccess(tx, actor, taskId, studentId);
    if (access.via === "history") throw new AccessDeniedError("Read-only");
    assertTaskWritable(tx, taskId);
    assertRotationConfirmed(tx, access.user.id, taskId, studentId);
    tx.insert(gradeDrafts)
      .values({ taskId, studentId, graderId: actor.id, answers, updatedAt: now })
      .onConflictDoUpdate({ target: [gradeDrafts.taskId, gradeDrafts.studentId, gradeDrafts.graderId], set: { answers, updatedAt: now } })
      .run();
  });
}

/** A draft is a plain object of strings / string arrays (it is loaded back into the sheet as-is). */
function isDraftShape(v: unknown): v is Answers {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  return Object.values(v).every((a) => typeof a === "string" || (Array.isArray(a) && a.every((x) => typeof x === "string")));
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

/** What a grade made with an older sheet version than the task's assigned one shows, and whether it is settled. */
export interface OlderSheetNotice {
  graded: number;
  current: number;
  /** The reviewer accepted the grade on its own version (S51): it publishes like any approved grade. */
  accepted: boolean;
  /** The reviewer returned it to be regraded with the assigned version (S51). */
  regrade: boolean;
  text: string;
}

/**
 * A grade made with an older sheet version than the task's assigned one. Resubmitting keeps the grade's own
 * version on purpose (moving grades between versions is the admin's re-score, or the reviewer's "regrade with the
 * current sheet"), so the page says so. The reviewer may also accept the grade on its own version (S51).
 */
export function olderSheetNotice(db: Reader, grade: Pick<Grade, "taskId" | "rubricVersionId"> & Partial<Pick<Grade, "olderSheet">>): OlderSheetNotice | null {
  const assigned = getTaskRubricVersionId(db, grade.taskId);
  if (!grade.rubricVersionId || !assigned || assigned === grade.rubricVersionId) return null;
  const versionOf = (id: number) => db.select({ version: rubricVersions.version, rubricId: rubricVersions.rubricId }).from(rubricVersions).where(eq(rubricVersions.id, id)).get();
  const graded = versionOf(grade.rubricVersionId);
  const current = versionOf(assigned);
  if (!graded || !current) return null;
  const accepted = grade.olderSheet === "accepted";
  const regrade = grade.olderSheet === "regrade";
  const sheet = graded.rubricId === current.rubricId ? `sheet v${graded.version}; the task now uses v${current.version}` : `a different grading sheet (v${graded.version}); the task now uses another one (v${current.version})`;
  const text = accepted
    ? `Graded with ${sheet} — the reviewer accepted it on v${graded.version}.`
    : regrade
      ? `Returned to be regraded with the current sheet (v${current.version}) — answers to unchanged questions were carried over from v${graded.version}.`
      : `Graded with ${sheet} — the reviewer can accept it on v${graded.version} or return it for a regrade (or an admin re-scores it).`;
  return { graded: graded.version, current: current.version, accepted, regrade, text };
}

/** Rubric units in the shape the checker mapping expects (option labels, plus the labels fixed in place — S51). */
export function sheetUnits(units: Unit[]): SheetUnitRef[] {
  return units.map((u) => {
    const aliases = Object.fromEntries(u.options.flatMap((o) => (o.formerLabels ?? []).map((f) => [f, o.label] as const)));
    return { key: u.key, keyNorm: u.keyNorm, options: u.options.map((o) => o.label), ...(Object.keys(aliases).length > 0 ? { aliases } : {}) };
  });
}
