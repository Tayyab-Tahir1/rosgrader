import fs from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeAnalysis, makeCourse, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, auditLog, courses, gradeAdjustments, grades, mailOutbox, submissions, tasks, users } from "@/lib/db/schema";
import { addAdjustment, setOverride } from "@/lib/grades/adjustments";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import { saveGrade } from "@/lib/grades/save";
import { updateTaskSettings } from "@/lib/grades/settings";
import { appendGradeToSheet, type SheetsPort } from "@/lib/grades/sheet-append";
import { assignFixtureRubric } from "@/lib/grades/testing/rubric";
import { renderQueued } from "@/lib/mail/outbox";
import { type Answers, type Rubric, unitsOf } from "@/lib/rubrics/model";
import { getVersionForGrading } from "@/lib/rubrics/repo";
import { goSafe } from "@/lib/safety/mode";
import { memoryDb, testEnv } from "@/test/helpers";
import { appendApproved, approveAll, approveGrade, editAndApprove, listReview, previewApproveAll, remindMe, returnGrade, reviewCount } from "./review";
import { setReviewer } from "./reviewer";

const T0 = new Date("2026-10-01T10:00:00Z");
const T1 = new Date("2026-10-01T11:00:00Z");

function complete(rubric: Rubric, pick: (labels: string[]) => string = (o) => o[0]): Answers {
  const out: Answers = {};
  for (const u of unitsOf(rubric)) {
    if (u.role === "grader_code" || u.role === "student_code") continue;
    if (u.options.length > 0) out[u.key] = u.kind === "multi_choice" ? [u.options[0].label] : pick(u.options.map((o) => o.label));
    else if (u.required) out[u.key] = u.role === "student_comment" ? "Good work — see the timer period." : "ok";
  }
  return out;
}

let db: Db;
let first: Actor; // the reviewer by default
let second: Actor;
let g1: Actor;
let g2: Actor;
let taskId: number;
let courseId: number;
let versionId: number;
let rubric: Rubric;
let studentIds: number[];

function setup(opts: { safe?: boolean } = {}) {
  testEnv();
  db = memoryDb({ safe: opts.safe });
  first = { id: makeUser(db, "admin", "Admin First", "first@example.test", new Date("2026-09-01T00:00:00Z")).id, role: "admin" };
  second = { id: makeUser(db, "admin", "Admin Second", "second@example.test", new Date("2026-09-02T00:00:00Z")).id, role: "admin" };
  db.update(users).set({ graderCode: "900009" }).where(eq(users.id, first.id)).run();
  const a = makeUser(db, "grader", "Grader Alpha", "alpha@example.test");
  const b = makeUser(db, "grader", "Grader Beta", "beta@example.test");
  db.update(users).set({ graderCode: "900001" }).where(eq(users.id, a.id)).run();
  db.update(users).set({ graderCode: "900002" }).where(eq(users.id, b.id)).run();
  g1 = { id: a.id, role: "grader" };
  g2 = { id: b.id, role: "grader" };
  const course = makeCourse(db, 37892);
  courseId = course.id;
  taskId = makeTask(db, course.id, "Task 2", 2, new Date("2026-09-30T10:00:00Z"), T0).id;
  const studs = makeStudents(db, course.id, 5, 1000, T0);
  studentIds = studs.map((s) => s.id);
  studs.forEach((s, i) => {
    makeSubmission(db, taskId, s.id, { at: new Date("2026-09-29T12:00:00Z") });
    makeAllocation(db, taskId, s.id, i === 4 ? first.id : g1.id, T0);
  });
  versionId = assignFixtureRubric(db, first, taskId);
  rubric = getVersionForGrading(db, first, versionId);
}

const submit = (i: number, answers: Answers = complete(rubric), actor: Actor = g1, confirmResubmit = false) =>
  saveGrade(db, actor, { taskId, studentId: studentIds[i], answers, rubricVersionId: versionId, confirmResubmit }, T0);
const current = (i: number) => db.select().from(grades).where(and(eq(grades.studentId, studentIds[i]), eq(grades.isCurrent, true))).get()!;
const row = (i: number) => listReview(db, first, courseId).rows.find((r) => r.studentId === studentIds[i])!;

beforeEach(() => setup());

describe("submit → review list", () => {
  it("a grader's Submit is 'submitted' and lands in To review; the list shows who, what and how it was graded", () => {
    const r = submit(0);
    expect(r.grade.reviewStatus).toBe("submitted");
    const list = listReview(db, second, courseId); // any admin may look
    expect(list.reviewer).toMatchObject({ id: first.id, fullName: "Admin First" });
    expect(list.counts).toEqual({ to_review: 1, returned: 0, approved: 0, changed: 0 });
    expect(list.rows[0]).toMatchObject({ gradeId: r.grade.id, studentCode: "901001", studentName: "Student 01", graderName: "Grader Alpha", bucket: "to_review", ownGrade: false });
    expect(list.rows[0].final).toBe(r.points);
    expect(list.rows[0].counts).toMatchObject({ autoKept: 0, edited: 0 });
  });

  it("graders cannot list; archived courses still list read-only", () => {
    expect(() => listReview(db, g1, courseId)).toThrow(AccessDeniedError);
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, courseId)).run();
    expect(listReview(db, first, courseId).rows).toEqual([]);
  });

  it("filters by task and grader; the reviewer's own grades are flagged", () => {
    submit(0);
    submit(4, complete(rubric), first);
    const all = listReview(db, first, courseId);
    expect(all.rows.map((r) => [r.studentCode, r.ownGrade])).toEqual([["901001", false], ["901005", true]]);
    expect(listReview(db, first, courseId, { graderId: first.id }).rows.map((r) => r.studentCode)).toEqual(["901005"]);
    expect(listReview(db, first, courseId, { taskId: taskId + 99 }).rows).toEqual([]);
  });
});

describe("approve", () => {
  it("the reviewer approves: status, approved final and comment hash, audit; idempotent", () => {
    const r = submit(0);
    const out = approveGrade(db, first, r.grade.id, T1);
    expect(out).toMatchObject({ approved: true });
    expect(current(0)).toMatchObject({ reviewStatus: "approved", reviewedBy: first.id, approvedFinal: r.points });
    expect(current(0).approvedCommentHash).toHaveLength(64);
    expect(row(0).bucket).toBe("approved");
    expect(db.select().from(auditLog).where(eq(auditLog.action, "review.approve")).all()).toHaveLength(1);
    expect(approveGrade(db, first, r.grade.id, T1)).toMatchObject({ approved: false });
    expect(db.select().from(auditLog).where(eq(auditLog.action, "review.approve")).all()).toHaveLength(1);
  });

  it("refuses everyone but the effective reviewer: another admin, a grader, the grader of that very grade", () => {
    const r = submit(0);
    expect(() => approveGrade(db, second, r.grade.id, T1)).toThrow(AccessDeniedError);
    expect(() => approveGrade(db, g1, r.grade.id, T1)).toThrow(AccessDeniedError);
    expect(() => approveGrade(db, g2, r.grade.id, T1)).toThrow(AccessDeniedError);
    expect(current(0).reviewStatus).toBe("submitted");
  });

  it("follows the setting: after the first admin picks someone else, the old reviewer is refused", () => {
    const r = submit(0);
    setReviewer(db, first, courseId, second.id, T0);
    expect(() => approveGrade(db, first, r.grade.id, T1)).toThrow(AccessDeniedError);
    expect(approveGrade(db, second, r.grade.id, T1)).toMatchObject({ approved: true });
  });

  it("refuses a grade that was replaced meanwhile, a returned one, and an archived course", () => {
    const r = submit(0);
    submit(0, complete(rubric, (o) => o.at(-1)!), g1, true);
    expect(() => approveGrade(db, first, r.grade.id, T1)).toThrow(/replaced|no longer/i);
    const latest = current(0);
    returnGrade(db, first, latest.id, "Please check the wheel rows", T1);
    expect(() => approveGrade(db, first, latest.id, T1)).toThrow(/returned/i);
    submit(1);
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, courseId)).run();
    expect(() => approveGrade(db, first, current(1).id, T1)).toThrow(/archived/);
  });

  it("the reviewer's own grade is approved with the same action", () => {
    const r = submit(4, complete(rubric), first);
    expect(row(4).ownGrade).toBe(true);
    expect(approveGrade(db, first, r.grade.id, T1)).toMatchObject({ approved: true });
  });
});

describe("return to grader", () => {
  it("needs a note; the grade becomes returned, the grader is mailed (student code only), and not approvable", () => {
    const r = submit(0);
    expect(() => returnGrade(db, first, r.grade.id, "   ", T1)).toThrow(DomainError);
    returnGrade(db, first, r.grade.id, "The wheel rows look wrong — please re-check.", T1);
    expect(current(0)).toMatchObject({ reviewStatus: "returned", reviewNote: "The wheel rows look wrong — please re-check.", reviewedBy: first.id });
    expect(row(0).bucket).toBe("returned");
    const mail = db.select().from(mailOutbox).all().find((m) => m.template === "review_returned")!;
    expect(mail.toAddress).toBe("alpha@example.test");
    const text = renderQueued(mail).text;
    expect(text).toContain("901001");
    expect(text).toContain("The wheel rows look wrong");
    expect(text).not.toContain("Student 01");
    expect(db.select().from(auditLog).where(eq(auditLog.action, "review.return")).all()).toHaveLength(1);
  });

  it("only the reviewer may return; direct calls by another admin or a grader are refused", () => {
    const r = submit(0);
    expect(() => returnGrade(db, second, r.grade.id, "no", T1)).toThrow(AccessDeniedError);
    expect(() => returnGrade(db, g1, r.grade.id, "no", T1)).toThrow(AccessDeniedError);
    expect(current(0).reviewStatus).toBe("submitted");
  });

  it("return → resubmit → approve", () => {
    const r = submit(0);
    returnGrade(db, first, r.grade.id, "Check the comment", T1);
    const again = submit(0, complete(rubric, (o) => o.at(-1)!), g1, true);
    expect(again.grade.reviewStatus).toBe("submitted");
    expect(again.grade.reviewNote).toBeNull();
    expect(row(0).bucket).toBe("to_review");
    expect(approveGrade(db, first, again.grade.id, T1)).toMatchObject({ approved: true });
    expect(row(0).bucket).toBe("approved");
  });

  it("an approved grade can still be taken back by the reviewer; the approval is withdrawn", () => {
    const r = submit(0);
    approveGrade(db, first, r.grade.id, T1);
    returnGrade(db, first, r.grade.id, "Found a mistake", T1);
    expect(current(0)).toMatchObject({ reviewStatus: "returned", approvedFinal: null, approvedCommentHash: null });
  });
});

describe("changed after approval", () => {
  it("an adjustment by another admin flips it", () => {
    const r = submit(0);
    approveGrade(db, first, r.grade.id, T1);
    addAdjustment(db, second, taskId, studentIds[0], -1, "style penalty", T1);
    expect(row(0).bucket).toBe("changed");
    expect(listReview(db, first, courseId).counts.changed).toBe(1);
    // approving again approves the new final
    approveGrade(db, first, r.grade.id, T1);
    expect(row(0).bucket).toBe("approved");
    expect(current(0).approvedFinal).toBe(r.points - 1);
  });

  it("an override, a late penalty change and a re-score flip it; a rubric re-score is a points change on the same grade", () => {
    const r = submit(0);
    const s = submit(1);
    const t = submit(2);
    for (const g of [r, s, t]) approveGrade(db, first, g.grade.id, T1);
    setOverride(db, second, taskId, studentIds[0], 3, "appeal decision", T1);
    db.update(grades).set({ points: r.points + 2 }).where(eq(grades.id, s.grade.id)).run(); // what applyRescore does in place
    db.insert(gradeAdjustments).values({ taskId, studentId: studentIds[2], kind: "late_penalty", points: -1, reason: "late", createdBy: null, createdAt: T1 }).run();
    expect(listReview(db, first, courseId).rows.map((x) => x.bucket)).toEqual(["changed", "changed", "changed"]);
  });

  it("a comment change by a resubmission flips it, and so does an unchanged resubmission (a new version starts as submitted)", () => {
    const r = submit(0);
    approveGrade(db, first, r.grade.id, T1);
    const again = submit(0, complete(rubric), g1, true);
    expect(again.grade.reviewStatus).toBe("submitted");
    expect(row(0).bucket).toBe("changed");
  });

  it("a change inside the reviewer's own Edit and approve stays approved", () => {
    const r = submit(0);
    approveGrade(db, first, r.grade.id, T1);
    editAndApprove(db, first, { taskId, studentId: studentIds[0], answers: complete(rubric, (o) => o.at(-1)!), rubricVersionId: versionId, confirmResubmit: true }, T1);
    expect(row(0).bucket).toBe("approved");
  });
});

describe("edit and approve", () => {
  const edit = (actor: Actor, i = 0, answers: Answers = complete(rubric, (o) => o.at(-1)!)) =>
    editAndApprove(db, actor, { taskId, studentId: studentIds[i], answers, rubricVersionId: versionId, confirmResubmit: true }, T1);

  it("saves a new version approved in one go; the grader stays the grader, the reviewer is recorded, history kept", () => {
    const r = submit(0);
    const out = edit(first);
    expect(out.grade).toMatchObject({ graderId: g1.id, editedBy: first.id, reviewStatus: "approved", reviewedBy: first.id, isCurrent: true, supersededGradeId: r.grade.id });
    expect(out.grade.approvedFinal).toBe(loadScores(db, [taskId]).get(scoreKey(taskId, studentIds[0]))?.final);
    expect(db.select().from(grades).where(eq(grades.id, r.grade.id)).get()?.isCurrent).toBe(false);
    expect(db.select().from(grades).where(and(eq(grades.studentId, studentIds[0]))).all()).toHaveLength(2);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "review.edit_approve")).all()).toHaveLength(1);
    expect(row(0)).toMatchObject({ bucket: "approved", graderName: "Grader Alpha", editedByName: "Admin First" });
  });

  it("works on a returned grade too, and on the reviewer's own grade (no edited-by mail to themselves)", () => {
    const r = submit(0);
    returnGrade(db, first, r.grade.id, "fix", T1);
    expect(edit(first).grade.reviewStatus).toBe("approved");
    submit(4, complete(rubric), first);
    const before = db.select().from(mailOutbox).all().length;
    edit(first, 4);
    expect(db.select().from(mailOutbox).all().length).toBe(before);
  });

  it("mails the grader a summary of the changed rows with the student code and no student name", () => {
    submit(0);
    const out = edit(first);
    expect(out.changes.length).toBeGreaterThan(0);
    const mail = db.select().from(mailOutbox).all().find((m) => m.template === "review_edited")!;
    expect(mail.toAddress).toBe("alpha@example.test");
    const text = renderQueued(mail).text;
    expect(text).toContain("901001");
    expect(text).toContain("Admin First");
    expect(text).toContain(" → ");
    expect(text).not.toContain("Student 01");
    expect(renderQueued(mail).subject).toMatch(/Your grade for student 901001, Task 2 was edited by Admin First/);
  });

  it("refuses everyone but the reviewer, including the grader and another admin", () => {
    submit(0);
    expect(() => edit(second)).toThrow(AccessDeniedError);
    expect(() => edit(g1)).toThrow(AccessDeniedError);
    expect(db.select().from(grades).all()).toHaveLength(1);
  });

  it("refuses when nothing was graded yet", () => {
    expect(() => edit(first, 1)).toThrow(DomainError);
  });
});

describe("approve all", () => {
  it("approves every plain submitted grade and lists what it will not touch, with reasons", () => {
    for (let i = 0; i < 4; i++) submit(i);
    // student 1: high similarity with student 4
    const sub = db.select().from(submissions).where(eq(submissions.studentId, studentIds[1])).get()!;
    makeAnalysis(db, sub, { pass: 1, fail: 0, needsHuman: 0 }, [{ studentId: studentIds[3], score: 0.9 }]);
    // student 2: the grader confirmed a rotation override
    db.update(allocations).set({ overrideConfirmed: true }).where(eq(allocations.studentId, studentIds[2])).run();
    // student 3: more than half of the checker's rows edited
    const units = unitsOf(rubric).filter((u) => u.options.length > 0);
    const auto: Record<string, string> = {};
    for (const u of units) auto[u.key] = u.options[u.options.length - 1].label === current(3).answers[u.key] ? u.options[0].label : u.options[u.options.length - 1].label;
    db.update(grades).set({ autoAnswers: auto }).where(eq(grades.id, current(3).id)).run();
    const p = previewApproveAll(db, first, taskId);
    expect(p.approvable.map((r) => r.studentCode)).toEqual(["901001"]);
    expect(p.held.map((h) => [h.row.studentCode, h.reasons])).toEqual([
      ["901002", ["high similarity"]],
      ["901003", ["rotation override"]],
      ["901004", ["more than half of the checker's rows edited"]],
    ]);
    const done = approveAll(db, first, taskId, T1);
    expect(done).toMatchObject({ approved: 1, held: 3 });
    expect(current(0).reviewStatus).toBe("approved");
    for (const i of [1, 2, 3]) expect(current(i).reviewStatus).toBe("submitted");
    // each approval has its own audit entry, plus one for the batch
    expect(db.select().from(auditLog).where(eq(auditLog.action, "review.approve")).all()).toHaveLength(1);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "review.approve_all")).all()).toHaveLength(1);
    // idempotent
    expect(approveAll(db, first, taskId, T1)).toMatchObject({ approved: 0, held: 3 });
    // held ones are approved one by one
    expect(approveGrade(db, first, current(1).id, T1)).toMatchObject({ approved: true });
  });

  it("skips returned and changed-after-approval grades; counts only plain submitted ones", () => {
    const a = submit(0);
    const b = submit(1);
    submit(2);
    approveGrade(db, first, a.grade.id, T1);
    addAdjustment(db, second, taskId, studentIds[0], 1, "bonus", T1); // changed after approval
    returnGrade(db, first, b.grade.id, "check", T1);
    const p = previewApproveAll(db, first, taskId);
    expect(p.approvable.map((r) => r.studentCode)).toEqual(["901003"]);
    expect(approveAll(db, first, taskId, T1)).toMatchObject({ approved: 1 });
    expect(row(0).bucket).toBe("changed");
    expect(row(1).bucket).toBe("returned");
  });

  it("test grades kept in live mode are never swept in", () => {
    submit(0);
    db.update(grades).set({ isTest: true }).where(eq(grades.id, current(0).id)).run();
    expect(previewApproveAll(db, first, taskId).held.map((h) => h.reasons)).toEqual([["test grade in live mode"]]);
    expect(approveAll(db, first, taskId, T1)).toMatchObject({ approved: 0, held: 1 });
  });

  it("only the reviewer may confirm it", () => {
    submit(0);
    expect(() => approveAll(db, second, taskId, T1)).toThrow(AccessDeniedError);
    expect(() => approveAll(db, g1, taskId, T1)).toThrow(AccessDeniedError);
    expect(current(0).reviewStatus).toBe("submitted");
  });
});

describe("badge and reminder", () => {
  it("counts what waits for the reviewer: to review plus changed after approval", () => {
    const a = submit(0);
    submit(1);
    submit(2);
    expect(reviewCount(db, courseId)).toBe(3);
    approveGrade(db, first, a.grade.id, T1);
    expect(reviewCount(db, courseId)).toBe(2);
    returnGrade(db, first, current(1).id, "no", T1);
    expect(reviewCount(db, courseId)).toBe(1);
    addAdjustment(db, second, taskId, studentIds[0], 1, "bonus", T1);
    expect(reviewCount(db, courseId)).toBe(2);
  });

  it("'Remind me' mails the reviewer a digest once a day; nobody else can ask", () => {
    submit(0);
    submit(1);
    expect(remindMe(db, first, courseId, T1)).toEqual({ queued: true, count: 2 });
    expect(remindMe(db, first, courseId, T1)).toEqual({ queued: false, count: 2 });
    const mail = db.select().from(mailOutbox).all().find((m) => m.template === "review_digest")!;
    expect(mail.toAddress).toBe("first@example.test");
    expect(renderQueued(mail).subject).toContain("2 grades waiting");
    expect(() => remindMe(db, second, courseId, T1)).toThrow(AccessDeniedError);
  });

  it("nothing waiting: nothing is sent", () => {
    expect(remindMe(db, first, courseId, T1)).toEqual({ queued: false, count: 0 });
  });
});

describe("safe mode: the whole flow works on test grades", () => {
  beforeEach(() => setup({ safe: true }));

  it("submit, return, resubmit, edit, approve and approve-all all work; the grades are test grades", () => {
    const r = submit(0);
    expect(r.grade.isTest).toBe(true);
    returnGrade(db, first, r.grade.id, "fix", T1);
    const again = submit(0, complete(rubric), g1, true);
    expect(approveGrade(db, first, again.grade.id, T1)).toMatchObject({ approved: true });
    submit(1);
    editAndApprove(db, first, { taskId, studentId: studentIds[1], answers: complete(rubric, (o) => o.at(-1)!), rubricVersionId: versionId, confirmResubmit: true }, T1);
    submit(2);
    expect(approveAll(db, first, taskId, T1)).toMatchObject({ approved: 1, held: 0 });
    expect(listReview(db, first, courseId).counts.approved).toBe(3);
    goSafe(db, first, { ROSGRADER_SAFE_MODE: "0" }, T1); // no-op: already safe
    expect(loadScores(db, [taskId]).get(scoreKey(taskId, studentIds[0]))?.final).toBeGreaterThanOrEqual(0);
  });
});

describe("responses sheet: the row goes out on approval, once", () => {
  const SHEET = "1SyntheticResponsesSheet0123456789";
  const header = (JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "../../fixtures/google/task-2-header.json"), "utf8")) as { values: string[][] }).values[0];
  function fakeSheet() {
    const rows: string[][] = [];
    const port: SheetsPort = {
      header: async () => header,
      rows: async () => [header, ...rows],
      append: async (_id, row) => (rows.push(row), { sheetRow: rows.length + 1 }),
    };
    return { port, rows };
  }
  beforeEach(() => {
    updateTaskSettings(db, first, taskId, { appendToSheet: true });
    db.update(tasks).set({ responsesSheetId: SHEET }).where(eq(tasks.id, taskId)).run();
  });

  it("a grader's Submit sends nothing, not even when someone asks the sheet layer to retry", async () => {
    const sheet = fakeSheet();
    const r = submit(0);
    expect(r.appendPending).toBe(true);
    expect(await appendGradeToSheet(db, r.grade.id, sheet.port)).toMatchObject({ status: "skipped", reason: "waiting for approval" });
    expect(sheet.rows).toHaveLength(0);
  });

  it("approval appends the approved version exactly once; approving again or flushing again adds nothing", async () => {
    const sheet = fakeSheet();
    const r = submit(0);
    const out = approveGrade(db, first, r.grade.id, T1);
    expect(out).toMatchObject({ approved: true, appendPending: true });
    await appendApproved(db, [out.gradeId], sheet.port, T1);
    await appendApproved(db, [out.gradeId], sheet.port, T1);
    expect(sheet.rows).toHaveLength(1);
    expect(db.select().from(grades).where(eq(grades.id, r.grade.id)).get()).toMatchObject({ sheetStatus: "appended", sheetRow: 2 });
    expect(approveGrade(db, first, r.grade.id, T1)).toMatchObject({ approved: false, appendPending: false });
    // changed after approval and approved again: the row is already in the sheet
    addAdjustment(db, second, taskId, studentIds[0], 1, "bonus", T1);
    const again = approveGrade(db, first, r.grade.id, T1);
    expect(again).toMatchObject({ approved: true, appendPending: false });
    await appendApproved(db, [r.grade.id], sheet.port, T1);
    expect(sheet.rows).toHaveLength(1);
  });

  it("Edit and approve appends only the final version: the grader's unapproved version never reaches the sheet", async () => {
    const sheet = fakeSheet();
    const r = submit(0);
    const out = editAndApprove(db, first, { taskId, studentId: studentIds[0], answers: complete(rubric, (o) => o.at(-1)!), rubricVersionId: versionId, confirmResubmit: true }, T1);
    expect(out.appendPending).toBe(true);
    await appendApproved(db, [out.grade.id], sheet.port, T1);
    expect(await appendGradeToSheet(db, r.grade.id, sheet.port, T1)).toMatchObject({ status: "skipped" });
    expect(sheet.rows).toHaveLength(1);
    expect(db.select().from(grades).where(eq(grades.id, out.grade.id)).get()).toMatchObject({ sheetStatus: "appended" });
    expect(db.select().from(grades).where(eq(grades.id, r.grade.id)).get()?.sheetStatus).toBe("pending");
  });

  it("approve all appends every approved grade once; a returned grade never goes", async () => {
    const sheet = fakeSheet();
    const a = submit(0);
    submit(1);
    submit(2);
    returnGrade(db, first, a.grade.id, "check", T1);
    const done = approveAll(db, first, taskId, T1);
    expect(done.appendIds).toHaveLength(2);
    await appendApproved(db, done.appendIds, sheet.port, T1);
    expect(sheet.rows).toHaveLength(2);
    expect(await appendGradeToSheet(db, a.grade.id, sheet.port, T1)).toMatchObject({ status: "skipped" });
    expect(sheet.rows).toHaveLength(2);
  });

  it("a grade that changed after approval waits for the reviewer before it goes out", async () => {
    const sheet = fakeSheet();
    const r = submit(0);
    approveGrade(db, first, r.grade.id, T1);
    addAdjustment(db, second, taskId, studentIds[0], -1, "style", T1);
    expect(await appendGradeToSheet(db, r.grade.id, sheet.port, T1)).toMatchObject({ status: "skipped", reason: "waiting for approval" });
    expect(sheet.rows).toHaveLength(0);
  });

  it("safe mode rules stay: an approved test grade is held back from a real sheet", async () => {
    setup({ safe: true });
    updateTaskSettings(db, first, taskId, { appendToSheet: true });
    db.update(tasks).set({ responsesSheetId: SHEET }).where(eq(tasks.id, taskId)).run();
    const sheet = fakeSheet();
    const r = submit(0);
    approveGrade(db, first, r.grade.id, T1);
    expect(await appendGradeToSheet(db, r.grade.id, sheet.port, T1)).toMatchObject({ status: "skipped", reason: "safe mode" });
    expect(sheet.rows).toHaveLength(0);
  });
});
