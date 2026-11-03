import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { confirmRotation } from "@/lib/allocation/drops";
import { makeAllocation, makeAnalysis, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, analysisRuns, auditLog, courses, gradeAdjustments, gradeDrafts, grades, rubricVersions, students, submissions, taskRubric, tasks, users } from "@/lib/db/schema";
import { type Answers, type Rubric, unitsOf } from "@/lib/rubrics/model";
import { assignToTask, editRubric, getVersionForGrading, publishVersion } from "@/lib/rubrics/repo";
import { memoryDb, testEnv } from "@/test/helpers";
import { addAdjustment } from "./adjustments";
import { loadScores, scoreKey } from "./repo";
import { updateTaskSettings } from "./settings";
import { SheetsApiError } from "@/lib/google/sheets";
import { appendGradeToSheet, findGradeRow, SENDING_STALE_MS, type SheetsPort, sheetRetryable } from "./sheet-append";
import { currentGrade, identityAnswers, loadGradeDraft, olderSheetNotice, saveGrade, saveGradeDraft } from "./save";
import { assignFixtureRubric } from "./testing/rubric";
import { markApproved } from "@/lib/review/testing";

const HEADER = (JSON.parse(readFileSync(path.resolve(process.cwd(), "../../fixtures/google/task-2-header.json"), "utf8")) as { values: string[][] }).values[0];
const SHEET = "1SyntheticResponsesSheet0123456789";

/** Every required unit answered with its first option / some text (identity units are app-filled). */
function complete(rubric: Rubric, pick: (optionLabels: string[]) => string = (o) => o[0]): Answers {
  const out: Answers = {};
  for (const u of unitsOf(rubric)) {
    if (u.role === "grader_code" || u.role === "student_code") continue;
    if (u.options.length > 0) out[u.key] = u.kind === "multi_choice" ? [u.options[0].label] : pick(u.options.map((o) => o.label));
    else if (u.required) out[u.key] = u.role === "student_comment" ? "Good work — see the timer period." : "ok";
  }
  return out;
}

describe("grade save", () => {
  let db: Db;
  let w: {
    admin: ReturnType<typeof makeUser>;
    g: ReturnType<typeof makeUser>;
    other: ReturnType<typeof makeUser>;
    taskId: number;
    studentId: number;
    code: string;
    versionId: number;
    rubric: Rubric;
  };
  const G = () => ({ id: w.g.id, role: "grader" as const });
  const A = () => ({ id: w.admin.id, role: "admin" as const });

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    const admin = makeUser(db, "admin", "Admin", "a@example.test");
    const g = makeUser(db, "grader", "Grader Alpha", "g@example.test");
    const other = makeUser(db, "grader", "Other", "o@example.test");
    db.update(users).set({ graderCode: "900001" }).where(eq(users.id, g.id)).run();
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 2", 2, new Date("2026-09-18T10:00:00Z"));
    const [s] = makeStudents(db, course.id, 1, 0);
    makeSubmission(db, t.id, s.id, { at: new Date("2026-09-19T12:00:00Z"), late: true });
    makeAllocation(db, t.id, s.id, g.id);
    const versionId = assignFixtureRubric(db, { id: admin.id, role: "admin" }, t.id);
    w = { admin, g, other, taskId: t.id, studentId: s.id, code: s.code!, versionId, rubric: getVersionForGrading(db, { id: admin.id, role: "admin" }, versionId) };
  });

  it("validates on the server, fills the identity codes, scores with the assigned version and freezes it", () => {
    const r = saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
    const units = unitsOf(w.rubric);
    const grader = units.find((u) => u.role === "grader_code")!;
    const student = units.find((u) => u.role === "student_code")!;
    expect(r.grade.answers[grader.key]).toBe("900001");
    expect(r.grade.answers[student.key]).toBe(w.code);
    expect(r.grade).toMatchObject({ rubricVersionId: w.versionId, graderId: w.g.id, isCurrent: true, commentStudent: "Good work — see the timer period." });
    expect(typeof r.points).toBe("number");
    expect(db.select().from(rubricVersions).where(eq(rubricVersions.id, w.versionId)).get()?.status).toBe("frozen");
    expect(db.select().from(auditLog).where(eq(auditLog.action, "grade.save")).all()).toHaveLength(1);
  });

  it("records which grade a resubmission replaced (S9 N1)", () => {
    const first = saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
    expect(first.grade.supersededGradeId).toBeNull();
    const second = saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId, confirmResubmit: true });
    expect(second.grade.supersededGradeId).toBe(first.grade.id);
  });

  it("a posted grader code is ignored (the app fills it); the student code the grader corrected is filed and audited (S44)", () => {
    const units = unitsOf(w.rubric);
    const student = units.find((u) => u.role === "student_code")!;
    const grader = units.find((u) => u.role === "grader_code")!;
    const r = saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: { ...complete(w.rubric), [student.key]: " 123456 ", [grader.key]: "999999" }, rubricVersionId: w.versionId });
    expect(r.grade.answers[grader.key]).not.toBe("999999");
    expect(r.grade.answers[student.key]).toBe("123456");
    const entry = db.select().from(auditLog).where(eq(auditLog.action, "grade.save")).get();
    expect(entry?.meta).toMatchObject({ studentCode: { record: w.code, filed: "123456" } });
    // the student's record itself is left as it is
    expect(db.select({ code: students.code }).from(students).where(eq(students.id, w.studentId)).get()?.code).toBe(w.code);
  });

  it("a corrected student code must be six digits and not another student's (S44)", () => {
    const student = unitsOf(w.rubric).find((u) => u.role === "student_code")!;
    const [other] = makeStudents(db, db.select().from(tasks).get()!.courseId!, 1, 50);
    db.update(students).set({ code: "900777" }).where(eq(students.id, other.id)).run();
    const save = (code: string) => saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: { ...complete(w.rubric), [student.key]: code }, rubricVersionId: w.versionId });
    expect(() => save("12ab56")).toThrow("“12ab56” isn't a student code — a code is six digits (Student field)");
    expect(() => save("900777")).toThrow("Code 900777 belongs to another student — check the Student field");
    expect(db.select().from(grades).all()).toEqual([]);
    // nothing typed: the code on record
    expect(save("").grade.answers[student.key]).toBe(w.code);
  });

  it("a typed code already on another student's grade for this task is refused; the record's own never is (S44)", () => {
    const student = unitsOf(w.rubric).find((u) => u.role === "student_code")!;
    const [s2] = makeStudents(db, db.select().from(tasks).get()!.courseId!, 1, 90);
    makeSubmission(db, w.taskId, s2.id, { at: new Date("2026-09-19T12:00:00Z"), late: false });
    makeAllocation(db, w.taskId, s2.id, w.g.id);
    saveGrade(db, G(), { taskId: w.taskId, studentId: s2.id, answers: { ...complete(w.rubric), [student.key]: "123456" }, rubricVersionId: w.versionId });
    const save = (code: string) => saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: { ...complete(w.rubric), [student.key]: code }, rubricVersionId: w.versionId });
    expect(() => save("123456")).toThrow("Code 123456 is already on another student's grade for this task — check the Student field");
    expect(save(w.code).grade.answers[student.key]).toBe(w.code);
  });

  it("a resubmit records the Student value it replaced, also when it goes back to the record's (S44)", () => {
    const student = unitsOf(w.rubric).find((u) => u.role === "student_code")!;
    const save = (code: string, confirmResubmit = true) =>
      saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: { ...complete(w.rubric), [student.key]: code }, rubricVersionId: w.versionId, confirmResubmit });
    save("", false);
    save("123456");
    save(w.code);
    const studentCodeOf = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).all().map((e) => (e.meta as { studentCode?: unknown }).studentCode);
    // the first grade filed the record's code: nothing to note
    expect(studentCodeOf("grade.save")).toEqual([undefined]);
    expect(studentCodeOf("grade.resubmit")).toEqual([
      { record: w.code, filed: "123456", previous: w.code },
      { record: w.code, filed: w.code, previous: "123456" },
    ]);
  });

  it("the record's own code is filed as it is, even in a shape a grader couldn't type (S44)", () => {
    const student = unitsOf(w.rubric).find((u) => u.role === "student_code")!;
    db.update(students).set({ code: "9000011" }).where(eq(students.id, w.studentId)).run();
    const r = saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: { ...complete(w.rubric), [student.key]: " 9000011 " }, rubricVersionId: w.versionId });
    expect(r.grade.answers[student.key]).toBe("9000011");
  });

  it("refuses missing required rows, unknown keys, foreign options and a changed sheet", () => {
    const base = complete(w.rubric);
    const grid = unitsOf(w.rubric).find((u) => u.kind === "grid_row")!;
    const missing = { ...base };
    delete missing[grid.key];
    expect(() => saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: missing, rubricVersionId: w.versionId })).toThrow(/missing/);
    expect(() => saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: { ...base, bogus: "Yes" }, rubricVersionId: w.versionId })).toThrow(/unknown_key/);
    expect(() => saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: { ...base, [grid.key]: "Maybe" }, rubricVersionId: w.versionId })).toThrow(/unknown_option/);
    expect(() => saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: { ...base, [grid.key]: { toString: 1 } }, rubricVersionId: w.versionId })).toThrow(/bad_shape/);
    expect(() => saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: base, rubricVersionId: w.versionId + 99 })).toThrow(/sheet changed/);
    expect(db.select().from(grades).all()).toEqual([]);
  });

  it("refuses non-allocated graders, read-only history, duplicate options and tasks without an assigned sheet", () => {
    const other = { id: w.other.id, role: "grader" as const };
    const save = (actor: { id: number; role: "grader" | "admin" }, answers: Record<string, unknown> = complete(w.rubric), extra: Partial<Parameters<typeof saveGrade>[2]> = {}) =>
      saveGrade(db, actor, { taskId: w.taskId, studentId: w.studentId, answers, rubricVersionId: w.versionId, ...extra });
    // not allocated
    expect(() => save(other)).toThrow(AccessDeniedError);
    // duplicates: the same option twice on a one-answer row
    const grid = unitsOf(w.rubric).find((u) => u.kind === "grid_row")!;
    expect(() => save(G(), { ...complete(w.rubric), [grid.key]: [grid.options[0].label, grid.options[0].label] })).toThrow(/cannot be saved/);
    // no sheet assigned (a first grade needs the task's assigned version)
    const link = db.select().from(taskRubric).get()!;
    db.delete(taskRubric).run();
    expect(() => save(G())).toThrow(/No grading sheet/);
    db.insert(taskRubric).values(link).run();
    // history: the grader's grade stays readable after the student moves to someone else, but not writable
    save(G());
    db.update(allocations).set({ graderId: w.other.id }).where(eq(allocations.studentId, w.studentId)).run();
    expect(() => save(G(), complete(w.rubric), { confirmResubmit: true })).toThrow(/read-only/);
    expect(db.select().from(grades).all()).toHaveLength(1);
  });

  it("the final score = rubric points + adjustments (late penalty included), with the version frozen", () => {
    updateTaskSettings(db, A(), w.taskId, { latePenalty: { enabled: true, pointsPerDay: 1, cap: null, graceMinutes: 0 } });
    const r = saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
    addAdjustment(db, A(), w.taskId, w.studentId, 1.5, "bonus: extra feature");
    const score = loadScores(db, [w.taskId]).get(scoreKey(w.taskId, w.studentId))!;
    expect(score.rubricScore).toBe(r.points);
    expect(score.adjustments.map((a) => a.points).sort()).toEqual([-2, 1.5]);
    expect(score.final).toBe(Math.max(0, r.points - 2 + 1.5));
    expect(db.select().from(rubricVersions).where(eq(rubricVersions.id, w.versionId)).get()?.status).toBe("frozen");
  });

  it("stores what the checker pre-selected next to the final answers, with the analysis run", () => {
    const grid = unitsOf(w.rubric).filter((u) => u.kind === "grid_row").slice(0, 3);
    const submission = db.select().from(submissions).get()!;
    const report = {
      schema_version: "1",
      status: "ok",
      checks: [],
      similarity: [],
      rubric: grid.map((u, i) => ({
        item_title: u.title,
        row: u.row,
        row_key: u.key,
        row_key_norm: u.keyNorm,
        answer: u.options[i === 2 ? 1 : 0].label,
        confidence: i === 2 ? 0.3 : 0.9,
        basis: i === 2 ? "needs_human" : "auto",
        check_ids: [],
        explanation: "",
      })),
    };
    const run = makeAnalysis(db, submission, { pass: 0, fail: 0, needsHuman: 0 });
    db.update(analysisRuns).set({ report }).where(eq(analysisRuns.id, run.id)).run();
    // grader keeps the first suggestion and edits the second
    const answers = complete(w.rubric);
    answers[grid[1].key] = grid[1].options[1].label;
    const r = saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers, rubricVersionId: w.versionId });
    expect(r.grade.analysisRunId).toBe(run.id);
    // the low-confidence needs-human row was never pre-selected, so it is not "auto said"
    expect(r.grade.autoAnswers).toEqual({ [grid[0].key]: grid[0].options[0].label, [grid[1].key]: grid[1].options[0].label });
    expect(r.counts).toMatchObject({ autoKept: 1, edited: 1 });
  });

  it("resubmitting needs confirmation and the same grader or an admin; history is kept", () => {
    saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
    expect(() => saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId })).toThrow(/Edit & resubmit/);
    const again = saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric, (o) => o.at(-1)!), rubricVersionId: w.versionId, confirmResubmit: true });
    expect(again.resubmitted).toBe(true);
    expect(db.select().from(grades).all().map((g) => g.isCurrent)).toEqual([false, true]);
    expect(currentGrade(db, w.taskId, w.studentId)?.graderName).toBe("Grader Alpha");
    // another grader who is not allocated cannot, an admin can
    expect(() => saveGrade(db, { id: w.other.id, role: "grader" }, { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId, confirmResubmit: true })).toThrow(AccessDeniedError);
    expect(saveGrade(db, A(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId, confirmResubmit: true }).grade.graderId).toBe(w.g.id);
  });

  it("an admin's correction stays the original grader's grade (their code), the admin is in the audit", () => {
    saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
    // the admin has no grader code of their own — not needed to correct someone else's grade
    const fixed = saveGrade(db, A(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric, (o) => o.at(-1)!), rubricVersionId: w.versionId, confirmResubmit: true });
    const graderKey = unitsOf(w.rubric).find((u) => u.role === "grader_code")!.key;
    expect(fixed.grade).toMatchObject({ graderId: w.g.id });
    expect(fixed.grade.answers[graderKey]).toBe("900001");
    const entry = db.select().from(auditLog).where(eq(auditLog.action, "grade.resubmit")).get();
    expect(entry).toMatchObject({ actorId: w.admin.id });
    expect(entry?.meta).toMatchObject({ graderId: w.g.id });
    // …so the original grader can still resubmit it afterwards
    expect(saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId, confirmResubmit: true }).resubmitted).toBe(true);
  });

  it("a resubmit may keep the grade's own sheet version after a newer one is assigned; a first grade may not", () => {
    saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
    // the admin edits the (now frozen) sheet: a new version, published and assigned
    const rubricId = db.select().from(rubricVersions).where(eq(rubricVersions.id, w.versionId)).get()!.rubricId;
    const newer = editRubric(db, A(), rubricId).versionId;
    publishVersion(db, A(), newer);
    assignToTask(db, A(), newer, w.taskId);
    expect(newer).not.toBe(w.versionId);
    const again = saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId, confirmResubmit: true });
    expect(again.grade.rubricVersionId).toBe(w.versionId);
    const moved = saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: newer, confirmResubmit: true });
    expect(moved.grade.rubricVersionId).toBe(newer);
    // the old version is no longer allowed once the grade moved on
    expect(() => saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId, confirmResubmit: true })).toThrow(/sheet changed/);
  });

  it("a grade made with an older sheet version gets a notice (resubmitting keeps that version deliberately)", () => {
    const first = saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
    expect(olderSheetNotice(db, first.grade)).toBeNull();
    const rubricId = db.select().from(rubricVersions).where(eq(rubricVersions.id, w.versionId)).get()!.rubricId;
    const newer = editRubric(db, A(), rubricId).versionId;
    publishVersion(db, A(), newer);
    assignToTask(db, A(), newer, w.taskId);
    expect(olderSheetNotice(db, first.grade)).toEqual({
      graded: 1,
      current: 2,
      accepted: false,
      regrade: false,
      text: "Graded with sheet v1; the task now uses v2 — the reviewer can accept it on v1 or return it for a regrade (or an admin re-scores it).",
    });
    expect(olderSheetNotice(db, { ...first.grade, olderSheet: "accepted" })).toMatchObject({ accepted: true, text: "Graded with sheet v1; the task now uses v2 — the reviewer accepted it on v1." });
    expect(olderSheetNotice(db, { ...first.grade, olderSheet: "regrade" })).toMatchObject({ regrade: true, text: expect.stringContaining("regraded with the current sheet (v2)") });
  });

  it("a student without a code on record: the grader types it (S44); with nothing typed the grade is refused", () => {
    const studentKey = unitsOf(w.rubric).find((u) => u.role === "student_code")!.key;
    db.update(students).set({ code: null }).where(eq(students.id, w.studentId)).run();
    const answers = { ...complete(w.rubric), [studentKey]: "" };
    expect(() => saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers, rubricVersionId: w.versionId })).toThrow(
      "This student has no code on record — type it in the Student field, or use Get from Moodle",
    );
    expect(db.select().from(grades).all()).toEqual([]);
    const r = saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: { ...answers, [studentKey]: "900002" }, rubricVersionId: w.versionId });
    expect(r.grade.answers[studentKey]).toBe("900002");
  });

  it("a rotation repeat must be confirmed before drafts or grades are saved (not only on the page)", () => {
    const earlier = makeTask(db, db.select().from(tasks).get()!.courseId!, "Task 1", 1, new Date("2026-09-11T10:00:00Z"));
    makeGrade(db, earlier.id, w.studentId, w.g.id, 7);
    expect(() => saveGradeDraft(db, G(), w.taskId, w.studentId, { a: "b" })).toThrow(/graded this student before/);
    expect(() => saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId })).toThrow(/graded this student before/);
    confirmRotation(db, G(), w.taskId, w.studentId);
    saveGradeDraft(db, G(), w.taskId, w.studentId, { a: "b" });
    expect(saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId }).resubmitted).toBe(false);
  });

  it("needs a grader code, refuses archived courses, applies the late penalty, clears the draft", () => {
    db.update(users).set({ graderCode: null }).where(eq(users.id, w.g.id)).run();
    expect(() => saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId })).toThrow(/grader code/);
    db.update(users).set({ graderCode: "900001" }).where(eq(users.id, w.g.id)).run();
    updateTaskSettings(db, A(), w.taskId, { latePenalty: { enabled: true, pointsPerDay: 1, cap: null, graceMinutes: 0 } });
    saveGradeDraft(db, G(), w.taskId, w.studentId, { a: "b" });
    expect(loadGradeDraft(db, w.g.id, w.taskId, w.studentId)?.answers).toEqual({ a: "b" });
    saveGrade(db, G(), { taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
    expect(db.select().from(gradeDrafts).all()).toEqual([]);
    expect(db.select().from(gradeAdjustments).get()).toMatchObject({ kind: "late_penalty", points: -2 });
    db.update(courses).set({ status: "archived" }).run();
    expect(() => saveGradeDraft(db, G(), w.taskId, w.studentId, {})).toThrow(/archived/);
  });

  it("drafts are private to the grader and bounded", () => {
    expect(() => saveGradeDraft(db, { id: w.other.id, role: "grader" }, w.taskId, w.studentId, {})).toThrow(AccessDeniedError);
    expect(() => saveGradeDraft(db, G(), w.taskId, w.studentId, { a: "x".repeat(300_000) })).toThrow(DomainError);
    for (const bad of [undefined, null, "x", [1], { a: 1 }, { a: [1] }]) {
      expect(() => saveGradeDraft(db, G(), w.taskId, w.studentId, bad)).toThrow(/draft could not be saved/);
    }
  });

  describe("responses-sheet append", () => {
    type Mode = "ok" | "4xx" | "5xx" | "write-then-timeout" | "network";
    /**
     * A fake responses sheet: `append` writes (or not) and then fails according to `mode`; `rows` reads the tab back
     * the way Sheets renders USER_ENTERED cells (timestamps without zero padding, codes as plain numbers).
     */
    function port(opts: { mode?: Mode; readFails?: boolean } = {}) {
      const rows: string[][] = [];
      const calls = { append: 0, rows: 0 };
      let mode: Mode = opts.mode ?? "ok";
      const p: SheetsPort = {
        header: async () => HEADER,
        rows: async () => {
          calls.rows += 1;
          if (opts.readFails) throw new SheetsApiError(503, "Google Sheets request failed with HTTP 503");
          const ts = HEADER.findIndex((h) => /^timestamp$/i.test(h));
          return [HEADER, ...rows.map((r) => r.map((c, i) => (i === ts ? c.replace(/\b0(\d)/g, "$1") : c)))];
        },
        append: async (_id, row) => {
          calls.append += 1;
          if (mode === "4xx") throw new SheetsApiError(403, "Google Sheets request failed with HTTP 403");
          if (mode === "5xx") throw new SheetsApiError(503, "Google Sheets request failed with HTTP 503");
          if (mode === "network") throw new TypeError("fetch failed");
          rows.push(row);
          if (mode === "write-then-timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
          return { sheetRow: 1 + rows.length };
        },
      };
      return { p, rows, calls, setMode: (m: Mode) => (mode = m) };
    }
    /** A grade the reviewing admin has approved (only approved grades go to the sheet). */
    const save = (input: Parameters<typeof saveGrade>[2]) => {
      const r = saveGrade(db, G(), input);
      markApproved(db, r.grade.id, w.admin.id);
      return r;
    };
    const enable = () => {
      updateTaskSettings(db, A(), w.taskId, { appendToSheet: true });
      db.update(tasks).set({ responsesSheetId: SHEET }).where(eq(tasks.id, w.taskId)).run();
    };

    it("is off by default; when on, appends one row matching the header, once", async () => {
      const off = save({ taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
      expect(off.appendPending).toBe(false);
      expect(await appendGradeToSheet(db, off.grade.id, port().p)).toMatchObject({ status: "skipped" });

      enable();
      const on = save({ taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId, confirmResubmit: true });
      expect(on.appendPending).toBe(true);
      const { p, rows } = port();
      expect(await appendGradeToSheet(db, on.grade.id, p)).toEqual({ status: "appended", sheetRow: 2 });
      expect(await appendGradeToSheet(db, on.grade.id, p)).toEqual({ status: "appended", sheetRow: 2 });
      expect(rows).toHaveLength(1);
      const row = rows[0];
      expect(row[HEADER.indexOf("Email Address")]).toBe("g@example.test");
      expect(row[HEADER.indexOf("Code of the student grading (your student code)")]).toBe("900001");
      expect(row[HEADER.indexOf("Code of the student to grade")]).toBe(w.code);
      expect(db.select().from(grades).where(eq(grades.id, on.grade.id)).get()).toMatchObject({ sheetStatus: "appended", sheetRow: 2, sheetAttempts: 1 });
    });

    it("a definite 4xx is a plain failure: the retry appends without reading the sheet first", async () => {
      enable();
      const r = save({ taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
      const sheet = port({ mode: "4xx" });
      expect(await appendGradeToSheet(db, r.grade.id, sheet.p)).toMatchObject({ status: "failed" });
      const g = db.select().from(grades).where(eq(grades.id, r.grade.id)).get()!;
      expect(g).toMatchObject({ sheetStatus: "failed", sheetAttempts: 1 });
      expect(sheetRetryable(g)).toBe("retry");
      sheet.setMode("ok");
      expect(await appendGradeToSheet(db, r.grade.id, sheet.p)).toMatchObject({ status: "appended" });
      expect(sheet.calls).toEqual({ append: 2, rows: 0 });
      expect(sheet.rows).toHaveLength(1);
    });

    it("written then timed out: the grade is 'unknown', and the retry finds the row instead of appending again", async () => {
      enable();
      const r = save({ taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
      const sheet = port({ mode: "write-then-timeout" });
      expect(await appendGradeToSheet(db, r.grade.id, sheet.p)).toMatchObject({ status: "unknown" });
      const g = db.select().from(grades).where(eq(grades.id, r.grade.id)).get()!;
      expect(g.sheetStatus).toBe("unknown");
      expect(sheetRetryable(g)).toBe("reconcile");
      sheet.setMode("ok");
      expect(await appendGradeToSheet(db, r.grade.id, sheet.p)).toEqual({ status: "appended", sheetRow: 2 });
      expect(sheet.rows).toHaveLength(1);
      expect(sheet.calls).toEqual({ append: 1, rows: 1 });
      expect(db.select().from(auditLog).where(eq(auditLog.action, "grade.sheet_reconciled")).all()).toHaveLength(1);
    });

    it("5xx and network errors are ambiguous too; a reconcile that finds nothing appends once", async () => {
      enable();
      const r = save({ taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
      const sheet = port({ mode: "5xx" });
      expect(await appendGradeToSheet(db, r.grade.id, sheet.p)).toMatchObject({ status: "unknown" });
      sheet.setMode("network");
      expect(await appendGradeToSheet(db, r.grade.id, sheet.p)).toMatchObject({ status: "unknown" });
      sheet.setMode("ok");
      expect(await appendGradeToSheet(db, r.grade.id, sheet.p)).toMatchObject({ status: "appended" });
      expect(sheet.rows).toHaveLength(1);
      expect(sheet.calls).toEqual({ append: 3, rows: 2 });
    });

    it("an ambiguous grade is never appended blind: if the sheet cannot be read, it stays 'unknown'", async () => {
      enable();
      const r = save({ taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
      expect(await appendGradeToSheet(db, r.grade.id, port({ mode: "write-then-timeout" }).p)).toMatchObject({ status: "unknown" });
      const unreadable = port({ readFails: true });
      expect(await appendGradeToSheet(db, r.grade.id, unreadable.p)).toMatchObject({ status: "unknown" });
      expect(unreadable.calls.append).toBe(0);
      expect(db.select().from(grades).where(eq(grades.id, r.grade.id)).get()?.sheetStatus).toBe("unknown");
    });

    it("the row lookup matches timestamp + both codes, whatever the sheet's date rendering", () => {
      const ts = HEADER.findIndex((h) => /^timestamp$/i.test(h));
      const gc = HEADER.indexOf("Code of the student grading (your student code)");
      const sc = HEADER.indexOf("Code of the student to grade");
      const ours = HEADER.map(() => "");
      ours[ts] = "01/10/2026 09:05:07";
      ours[gc] = "900001";
      ours[sc] = "900002";
      const other = [...ours];
      other[sc] = "900003";
      const rendered = [...ours];
      rendered[ts] = "1/10/2026 9:05:07";
      const map = { graderCode: HEADER[gc], studentCode: HEADER[sc], commentStudent: null, commentTeachers: null };
      expect(findGradeRow(HEADER, [HEADER, other, rendered], ours, map)).toBe(3);
      expect(findGradeRow(HEADER, [HEADER, other], ours, map)).toBeNull();
      const usDates = [...ours];
      usDates[ts] = "10/1/2026 9:05:07";
      expect(findGradeRow(HEADER, [HEADER, usDates], ours, map)).toBe(2);
    });

    it("a connector that cannot even connect is recorded as failed (not left pending)", async () => {
      enable();
      const r = save({ taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
      const outcome = await appendGradeToSheet(db, r.grade.id, async () => {
        throw new Error("GOOGLE_SA_JSON is not set");
      });
      expect(outcome).toMatchObject({ status: "failed", error: "GOOGLE_SA_JSON is not set" });
      const g = db.select().from(grades).where(eq(grades.id, r.grade.id)).get()!;
      expect(g).toMatchObject({ sheetStatus: "failed" });
      expect(sheetRetryable(g)).toBe("retry");
    });

    it("two concurrent sends append one row; a replaced grade is never sent", async () => {
      enable();
      const r = save({ taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
      const { p, rows } = port();
      const [a, b] = await Promise.all([appendGradeToSheet(db, r.grade.id, p), appendGradeToSheet(db, r.grade.id, p)]);
      expect(rows).toHaveLength(1);
      expect([a.status, b.status].sort()).toEqual(["appended", "skipped"]);

      const second = save({ taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId, confirmResubmit: true });
      const third = save({ taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId, confirmResubmit: true });
      expect(await appendGradeToSheet(db, second.grade.id, p)).toMatchObject({ status: "skipped", reason: /newer grade/ });
      expect(await appendGradeToSheet(db, third.grade.id, p)).toMatchObject({ status: "appended" });
      expect(rows).toHaveLength(2);
    });

    it("a send that died mid-way can be retried once it is stale", async () => {
      enable();
      const r = save({ taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
      const t0 = new Date();
      db.update(grades).set({ sheetStatus: "sending", updatedAt: t0 }).where(eq(grades.id, r.grade.id)).run();
      const g = () => db.select().from(grades).where(eq(grades.id, r.grade.id)).get()!;
      expect(sheetRetryable(g(), new Date(t0.getTime() + 60_000))).toBe(false);
      expect(await appendGradeToSheet(db, r.grade.id, port().p, new Date(t0.getTime() + 60_000))).toMatchObject({ status: "skipped" });
      // stale: the request may have written the row before the process died — reconcile, never blind-retry
      const later = new Date(t0.getTime() + SENDING_STALE_MS + 1);
      expect(sheetRetryable(g(), later)).toBe("reconcile");
      const sheet = port();
      expect(await appendGradeToSheet(db, r.grade.id, sheet.p, later)).toMatchObject({ status: "appended" });
      expect(sheet.calls).toEqual({ append: 1, rows: 1 });
    });

    it("a stale send whose row did reach the sheet is reconciled, not appended again", async () => {
      enable();
      const r = save({ taskId: w.taskId, studentId: w.studentId, answers: complete(w.rubric), rubricVersionId: w.versionId });
      // the first attempt wrote the row and the process died before recording it
      const sheet = port({ mode: "write-then-timeout" });
      await appendGradeToSheet(db, r.grade.id, sheet.p);
      const t0 = new Date();
      db.update(grades).set({ sheetStatus: "sending", updatedAt: t0 }).where(eq(grades.id, r.grade.id)).run();
      sheet.setMode("ok");
      expect(await appendGradeToSheet(db, r.grade.id, sheet.p, new Date(t0.getTime() + SENDING_STALE_MS + 1))).toEqual({ status: "appended", sheetRow: 2 });
      expect(sheet.rows).toHaveLength(1);
    });
  });

  describe("S44: the student's code comes from the system, not from the sheet's Student list", () => {
    const setUp = () => {
      const course = db.select().from(courses).get()!;
      const t = makeTask(db, course.id, "Task 3.2", 32, new Date("2026-10-01T10:00:00Z"));
      const versionId = assignFixtureRubric(db, A(), t.id, "task-3.2");
      const rubric = getVersionForGrading(db, A(), versionId);
      makeSubmission(db, t.id, w.studentId, { at: new Date("2026-09-30T12:00:00Z"), late: false });
      makeAllocation(db, t.id, w.studentId, w.g.id);
      // S46: the grader holds the student on Task 2 too (not graded yet) — the rotation is confirmed first
      confirmRotation(db, G(), t.id, w.studentId);
      const studentUnit = unitsOf(rubric).find((u) => u.role === "student_code")!;
      return { taskId: t.id, versionId, rubric, studentUnit };
    };
    const withStudentOptions = (rubric: Rubric, labels: string[]): Rubric =>
      ({
        ...rubric,
        sections: rubric.sections.map((sec) => ({
          ...sec,
          items: sec.items.map((i) => ("role" in i && i.role === "student_code" ? { ...i, options: labels.map((label, n) => ({ id: `s${n}`, label, points: 0 })) } : i)),
        })),
      }) as Rubric;

    it("a student the form's list lacks is graded and filed under their code from the system", () => {
      const x = setUp();
      expect(x.studentUnit.options.some((o) => o.label.includes("999998"))).toBe(false);
      db.update(students).set({ code: "999998" }).where(eq(students.id, w.studentId)).run();
      const answers = { ...complete(x.rubric) };
      delete answers[x.studentUnit.key];
      const r = saveGrade(db, G(), { taskId: x.taskId, studentId: w.studentId, answers, rubricVersionId: x.versionId });
      expect(r.grade.answers[x.studentUnit.key]).toBe("999998");
    });

    it("a correction from the list must be one student's code: a label holding two is refused, one another student holds too", () => {
      const x = setUp();
      db.update(students).set({ code: "999998" }).where(eq(students.id, w.studentId)).run();
      const custom = withStudentOptions(x.rubric, ["999991 / 999992", "999993", "999994"]);
      db.update(rubricVersions).set({ content: custom }).where(eq(rubricVersions.id, x.versionId)).run();
      const [holder] = makeStudents(db, db.select().from(courses).get()!.id, 1, 80);
      db.update(students).set({ code: "999994" }).where(eq(students.id, holder.id)).run();
      const save = (code: string) => saveGrade(db, G(), { taskId: x.taskId, studentId: w.studentId, answers: { ...complete(custom), [x.studentUnit.key]: code }, rubricVersionId: x.versionId });
      expect(() => save("999991 / 999992")).toThrow("“999991 / 999992” isn't one student's code — pick or type the student's own (Student field)");
      expect(() => save("999994")).toThrow("Code 999994 belongs to another student — check the Student field");
      expect(save("999993").grade.answers[x.studentUnit.key]).toBe("999993");
    });

    it("an option that is the code is still used, also one with letters attached when it is the only one", () => {
      const x = setUp();
      const key = x.studentUnit.key;
      expect(identityAnswers(withStudentOptions(x.rubric, ["999997", "999998"]), null, "999998")[key]).toBe("999998");
      expect(identityAnswers(withStudentOptions(x.rubric, ["999997IASM", "999998IASM"]), null, "999998")[key]).toBe("999998IASM");
      // two options holding the code: not guessed, the code itself
      expect(identityAnswers(withStudentOptions(x.rubric, ["999998IASM", "999998 IASB"]), null, "999998")[key]).toBe("999998");
      expect(identityAnswers(withStudentOptions(x.rubric, ["9999981"]), null, "999998")[key]).toBe("999998");
    });
  });

  describe("S35: a Grader dropdown of names (Task 3.2)", () => {
    const setUp = () => {
      const course = db.select().from(courses).get()!;
      const t = makeTask(db, course.id, "Task 3.2", 32, new Date("2026-10-01T10:00:00Z"));
      const versionId = assignFixtureRubric(db, A(), t.id, "task-3.2");
      const rubric = getVersionForGrading(db, A(), versionId);
      // the fixture's Student number item lists codes: give the student one of them
      const studentUnit = unitsOf(rubric).find((u) => u.role === "student_code")!;
      db.update(students).set({ code: studentUnit.options[0].label }).where(eq(students.id, w.studentId)).run();
      makeSubmission(db, t.id, w.studentId, { at: new Date("2026-09-30T12:00:00Z"), late: false });
      const graderKey = unitsOf(rubric).find((u) => u.role === "grader_code")!.key;
      return { taskId: t.id, versionId, rubric, graderKey };
    };

    it("files the grade under the grader's name option, not the first option, when the list has no codes", () => {
      const x = setUp();
      makeAllocation(db, x.taskId, w.studentId, w.g.id);
      confirmRotation(db, G(), x.taskId, w.studentId);
      const r = saveGrade(db, G(), { taskId: x.taskId, studentId: w.studentId, answers: complete(x.rubric), rubricVersionId: x.versionId });
      expect(r.grade.answers[x.graderKey]).toBe("Grader Alpha");
    });

    it("a grader without a code is matched by name too", () => {
      const x = setUp();
      db.update(users).set({ graderCode: null }).where(eq(users.id, w.g.id)).run();
      makeAllocation(db, x.taskId, w.studentId, w.g.id);
      confirmRotation(db, G(), x.taskId, w.studentId);
      const r = saveGrade(db, G(), { taskId: x.taskId, studentId: w.studentId, answers: complete(x.rubric), rubricVersionId: x.versionId });
      expect(r.grade.answers[x.graderKey]).toBe("Grader Alpha");
    });

    it("a grader the list doesn't name is told so, and nothing is saved", () => {
      const x = setUp();
      db.update(users).set({ graderCode: "900003" }).where(eq(users.id, w.other.id)).run();
      makeAllocation(db, x.taskId, w.studentId, w.other.id);
      const O = { id: w.other.id, role: "grader" as const };
      expect(() => saveGrade(db, O, { taskId: x.taskId, studentId: w.studentId, answers: complete(x.rubric), rubricVersionId: x.versionId })).toThrow(
        "You aren't on this sheet's “Grader” list — an admin can add the name under Grading sheets",
      );
      expect(db.select().from(grades).all()).toEqual([]);
    });

    it("identityAnswers: a full name, else the one option that is a word of it; codes still come first", () => {
      const x = setUp();
      const withOptions = (labels: string[]): Rubric =>
        ({
          ...x.rubric,
          sections: x.rubric.sections.map((sec) => ({
            ...sec,
            items: sec.items.map((i) => ("role" in i && i.role === "grader_code" ? { ...i, options: labels.map((label, n) => ({ id: `o${n}`, label, points: 0 })) } : i)),
          })),
        }) as Rubric;
      const firstNames = withOptions(["Laura", "Tayyab", "Ivan"]);
      expect(identityAnswers(firstNames, { graderCode: "256962", fullName: "Tayyab Tahir" }, null)[x.graderKey]).toBe("Tayyab");
      expect(identityAnswers(firstNames, { graderCode: null, fullName: "ivan" }, null)[x.graderKey]).toBe("Ivan");
      // no match: the bare code (refused on save), never a look-alike or the first option
      expect(identityAnswers(firstNames, { graderCode: "256962", fullName: "Juhan Tamm" }, null)[x.graderKey]).toBe("256962");
      expect(identityAnswers(firstNames, { graderCode: null, fullName: "Juhan Tamm" }, null)[x.graderKey]).toBeUndefined();
      // two options both a word of the name: ambiguous, so not guessed
      expect(identityAnswers(withOptions(["Tayyab", "Tahir"]), { graderCode: "256962", fullName: "Tayyab Tahir" }, null)[x.graderKey]).toBe("256962");
      // a list of codes still matches the code first
      expect(identityAnswers(withOptions(["256962 — T. Tahir", "Tayyab"]), { graderCode: "256962", fullName: "Tayyab Tahir" }, null)[x.graderKey]).toBe("256962 — T. Tahir");
    });
  });
});
