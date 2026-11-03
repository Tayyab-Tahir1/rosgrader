import fs from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeAnalysis, makeCourse, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, auditLog, courses, gradeAdjustments, grades, mailOutbox, rubricVersions, submissions, taskRubric, tasks, users } from "@/lib/db/schema";
import { addAdjustment, removeAdjustment, setOverride } from "@/lib/grades/adjustments";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import { saveGrade } from "@/lib/grades/save";
import { updateTaskSettings } from "@/lib/grades/settings";
import { appendGradeToSheet, type SheetsPort } from "@/lib/grades/sheet-append";
import { assignFixtureRubric } from "@/lib/grades/testing/rubric";
import { renderQueued } from "@/lib/mail/outbox";
import { type Answers, type Rubric, unitsOf, withDerivedKeys } from "@/lib/rubrics/model";
import { DEMO_RUBRIC } from "@/lib/rubrics/demo";
import { assignToTask, getVersionForGrading } from "@/lib/rubrics/repo";
import { goSafe } from "@/lib/safety/mode";
import { memoryDb, testEnv } from "@/test/helpers";
import { appendApproved, approveAll, approveGrade, describeChanges, editAndApprove, listReview, previewApproveAll, remindMe, returnGrade, reviewCount } from "./review";
import { feedbackHashOf } from "./state";
import { approveAllNow, approveNow, editNow, expectedNow } from "./testing";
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
    const out = approveNow(db, first, r.grade.id, T1);
    expect(out).toMatchObject({ approved: true });
    expect(current(0)).toMatchObject({ reviewStatus: "approved", reviewedBy: first.id, approvedFinal: r.points });
    expect(current(0).approvedCommentHash).toHaveLength(64);
    expect(row(0).bucket).toBe("approved");
    expect(db.select().from(auditLog).where(eq(auditLog.action, "review.approve")).all()).toHaveLength(1);
    expect(approveNow(db, first, r.grade.id, T1)).toMatchObject({ approved: false });
    expect(db.select().from(auditLog).where(eq(auditLog.action, "review.approve")).all()).toHaveLength(1);
  });

  it("refuses everyone but the effective reviewer: another admin, a grader, the grader of that very grade", () => {
    const r = submit(0);
    expect(() => approveNow(db, second, r.grade.id, T1)).toThrow(AccessDeniedError);
    expect(() => approveNow(db, g1, r.grade.id, T1)).toThrow(AccessDeniedError);
    expect(() => approveNow(db, g2, r.grade.id, T1)).toThrow(AccessDeniedError);
    expect(current(0).reviewStatus).toBe("submitted");
  });

  it("follows the setting: after the first admin picks someone else, the old reviewer is refused", () => {
    const r = submit(0);
    setReviewer(db, first, courseId, second.id, T0);
    expect(() => approveNow(db, first, r.grade.id, T1)).toThrow(AccessDeniedError);
    expect(approveNow(db, second, r.grade.id, T1)).toMatchObject({ approved: true });
  });

  it("refuses a grade that was replaced meanwhile, a returned one, and an archived course", () => {
    const r = submit(0);
    submit(0, complete(rubric, (o) => o.at(-1)!), g1, true);
    expect(() => approveNow(db, first, r.grade.id, T1)).toThrow(/replaced|no longer/i);
    const latest = current(0);
    returnGrade(db, first, latest.id, "Please check the wheel rows", T1);
    expect(() => approveNow(db, first, latest.id, T1)).toThrow(/returned/i);
    submit(1);
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, courseId)).run();
    expect(() => approveNow(db, first, current(1).id, T1)).toThrow(/archived/);
  });

  it("the reviewer's own grade is approved with the same action", () => {
    const r = submit(4, complete(rubric), first);
    expect(row(4).ownGrade).toBe(true);
    expect(approveNow(db, first, r.grade.id, T1)).toMatchObject({ approved: true });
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
    expect(approveNow(db, first, again.grade.id, T1)).toMatchObject({ approved: true });
    expect(row(0).bucket).toBe("approved");
  });

  it("an approved grade can still be taken back by the reviewer; the approval is withdrawn", () => {
    const r = submit(0);
    approveNow(db, first, r.grade.id, T1);
    returnGrade(db, first, r.grade.id, "Found a mistake", T1);
    expect(current(0)).toMatchObject({ reviewStatus: "returned", approvedFinal: null, approvedCommentHash: null });
  });
});

describe("changed after approval", () => {
  it("an adjustment by another admin flips it", () => {
    const r = submit(0);
    approveNow(db, first, r.grade.id, T1);
    addAdjustment(db, second, taskId, studentIds[0], -1, "style penalty", T1);
    expect(row(0).bucket).toBe("changed");
    expect(listReview(db, first, courseId).counts.changed).toBe(1);
    // approving again approves the new final
    approveNow(db, first, r.grade.id, T1);
    expect(row(0).bucket).toBe("approved");
    expect(current(0).approvedFinal).toBe(r.points - 1);
  });

  it("an override, a late penalty change and a re-score flip it; a rubric re-score is a points change on the same grade", () => {
    const r = submit(0);
    const s = submit(1);
    const t = submit(2);
    for (const g of [r, s, t]) approveNow(db, first, g.grade.id, T1);
    setOverride(db, second, taskId, studentIds[0], 3, "appeal decision", T1);
    db.update(grades).set({ points: r.points + 2 }).where(eq(grades.id, s.grade.id)).run(); // what applyRescore does in place
    db.insert(gradeAdjustments).values({ taskId, studentId: studentIds[2], kind: "late_penalty", points: -1, reason: "late", createdBy: null, createdAt: T1 }).run();
    expect(listReview(db, first, courseId).rows.map((x) => x.bucket)).toEqual(["changed", "changed", "changed"]);
  });

  it("a comment change by a resubmission flips it, and so does an unchanged resubmission (a new version starts as submitted)", () => {
    const r = submit(0);
    approveNow(db, first, r.grade.id, T1);
    const again = submit(0, complete(rubric), g1, true);
    expect(again.grade.reviewStatus).toBe("submitted");
    expect(row(0).bucket).toBe("changed");
  });

  it("a change inside the reviewer's own Edit and approve stays approved", () => {
    const r = submit(0);
    approveNow(db, first, r.grade.id, T1);
    editNow(db, first, { taskId, studentId: studentIds[0], answers: complete(rubric, (o) => o.at(-1)!), rubricVersionId: versionId, confirmResubmit: true }, T1);
    expect(row(0).bucket).toBe("approved");
  });
});

describe("edit and approve", () => {
  const edit = (actor: Actor, i = 0, answers: Answers = complete(rubric, (o) => o.at(-1)!)) =>
    editNow(db, actor, { taskId, studentId: studentIds[i], answers, rubricVersionId: versionId, confirmResubmit: true }, T1);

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
    const done = approveAllNow(db, first, taskId, T1);
    expect(done).toMatchObject({ approved: 1, held: 3 });
    expect(current(0).reviewStatus).toBe("approved");
    for (const i of [1, 2, 3]) expect(current(i).reviewStatus).toBe("submitted");
    // each approval has its own audit entry, plus one for the batch
    expect(db.select().from(auditLog).where(eq(auditLog.action, "review.approve")).all()).toHaveLength(1);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "review.approve_all")).all()).toHaveLength(1);
    // idempotent
    expect(approveAllNow(db, first, taskId, T1)).toMatchObject({ approved: 0, held: 3 });
    // held ones are approved one by one
    expect(approveNow(db, first, current(1).id, T1)).toMatchObject({ approved: true });
  });

  it("skips returned and changed-after-approval grades; counts only plain submitted ones", () => {
    const a = submit(0);
    const b = submit(1);
    submit(2);
    approveNow(db, first, a.grade.id, T1);
    addAdjustment(db, second, taskId, studentIds[0], 1, "bonus", T1); // changed after approval
    returnGrade(db, first, b.grade.id, "check", T1);
    const p = previewApproveAll(db, first, taskId);
    expect(p.approvable.map((r) => r.studentCode)).toEqual(["901003"]);
    expect(approveAllNow(db, first, taskId, T1)).toMatchObject({ approved: 1 });
    expect(row(0).bucket).toBe("changed");
    expect(row(1).bucket).toBe("returned");
  });

  it("test grades kept in live mode are never swept in", () => {
    submit(0);
    db.update(grades).set({ isTest: true }).where(eq(grades.id, current(0).id)).run();
    expect(previewApproveAll(db, first, taskId).held.map((h) => h.reasons)).toEqual([["test grade in live mode"]]);
    expect(approveAllNow(db, first, taskId, T1)).toMatchObject({ approved: 0, held: 1 });
  });

  it("only the reviewer may confirm it", () => {
    submit(0);
    expect(() => approveAllNow(db, second, taskId, T1)).toThrow(AccessDeniedError);
    expect(() => approveAllNow(db, g1, taskId, T1)).toThrow(AccessDeniedError);
    expect(current(0).reviewStatus).toBe("submitted");
  });
});

describe("badge and reminder", () => {
  it("counts what waits for the reviewer: to review plus changed after approval", () => {
    const a = submit(0);
    submit(1);
    submit(2);
    expect(reviewCount(db, courseId)).toBe(3);
    approveNow(db, first, a.grade.id, T1);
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
    expect(approveNow(db, first, again.grade.id, T1)).toMatchObject({ approved: true });
    submit(1);
    editNow(db, first, { taskId, studentId: studentIds[1], answers: complete(rubric, (o) => o.at(-1)!), rubricVersionId: versionId, confirmResubmit: true }, T1);
    submit(2);
    expect(approveAllNow(db, first, taskId, T1)).toMatchObject({ approved: 1, held: 0 });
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
    const out = approveNow(db, first, r.grade.id, T1);
    expect(out).toMatchObject({ approved: true, appendPending: true });
    await appendApproved(db, [out.gradeId], sheet.port, T1);
    await appendApproved(db, [out.gradeId], sheet.port, T1);
    expect(sheet.rows).toHaveLength(1);
    expect(db.select().from(grades).where(eq(grades.id, r.grade.id)).get()).toMatchObject({ sheetStatus: "appended", sheetRow: 2 });
    expect(approveNow(db, first, r.grade.id, T1)).toMatchObject({ approved: false, appendPending: false });
    // changed after approval and approved again: the row is already in the sheet
    addAdjustment(db, second, taskId, studentIds[0], 1, "bonus", T1);
    const again = approveNow(db, first, r.grade.id, T1);
    expect(again).toMatchObject({ approved: true, appendPending: false });
    await appendApproved(db, [r.grade.id], sheet.port, T1);
    expect(sheet.rows).toHaveLength(1);
  });

  it("Edit and approve appends only the final version: the grader's unapproved version never reaches the sheet", async () => {
    const sheet = fakeSheet();
    const r = submit(0);
    const out = editNow(db, first, { taskId, studentId: studentIds[0], answers: complete(rubric, (o) => o.at(-1)!), rubricVersionId: versionId, confirmResubmit: true }, T1);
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
    const done = approveAllNow(db, first, taskId, T1);
    expect(done.appendIds).toHaveLength(2);
    await appendApproved(db, done.appendIds, sheet.port, T1);
    expect(sheet.rows).toHaveLength(2);
    expect(await appendGradeToSheet(db, a.grade.id, sheet.port, T1)).toMatchObject({ status: "skipped" });
    expect(sheet.rows).toHaveLength(2);
  });

  it("a grade that changed after approval waits for the reviewer before it goes out", async () => {
    const sheet = fakeSheet();
    const r = submit(0);
    approveNow(db, first, r.grade.id, T1);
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
    approveNow(db, first, r.grade.id, T1);
    expect(await appendGradeToSheet(db, r.grade.id, sheet.port, T1)).toMatchObject({ status: "skipped", reason: "safe mode" });
    expect(sheet.rows).toHaveLength(0);
  });
});

describe("fix round 1", () => {
  const T2 = new Date("2026-10-01T12:00:00Z");

  describe("item 1: the approval covers every student-visible reason, not just the score", () => {
    it("an override with the same value and a new reason sends the grade back to review", () => {
      const r = submit(0);
      setOverride(db, first, taskId, studentIds[0], 7, "appeal decision", T0);
      approveNow(db, first, r.grade.id, T1);
      expect(row(0).bucket).toBe("approved");
      setOverride(db, second, taskId, studentIds[0], 7, "a different, much longer justification", T2);
      expect(row(0).bucket).toBe("changed");
    });

    it("a +2 / −2 pair with new reasons after approval is a change although the final score is the same", () => {
      const r = submit(0);
      const a = addAdjustment(db, first, taskId, studentIds[0], 2, "bonus: extra feature", T0);
      const b = addAdjustment(db, first, taskId, studentIds[0], -2, "penalty: style", T0);
      approveNow(db, first, r.grade.id, T1);
      const final = row(0).final;
      expect(row(0).bucket).toBe("approved");
      removeAdjustment(db, second, a.id, T2);
      removeAdjustment(db, second, b.id, T2);
      addAdjustment(db, second, taskId, studentIds[0], 2, "bonus: plagiarism check passed", T2);
      addAdjustment(db, second, taskId, studentIds[0], -2, "penalty: suspected copying", T2);
      expect(row(0).final).toBe(final);
      expect(row(0).bucket).toBe("changed");
    });
  });

  describe("item 2: Edit and approve refuses a version that is no longer current", () => {
    it("v1 open → the grader resubmits v2 → the reviewer's save is refused and v2 is untouched", () => {
      const v1 = submit(0);
      const seenV1 = expectedNow(db, v1.grade.id);
      const v2 = submit(0, complete(rubric, (o) => o.at(-1)!), g1, true);
      const before = db.select().from(grades).where(eq(grades.studentId, studentIds[0])).all();
      expect(() => editAndApprove(db, first, { taskId, studentId: studentIds[0], answers: complete(rubric), rubricVersionId: versionId, confirmResubmit: true, openedGradeId: v1.grade.id, expected: seenV1 }, T1)).toThrow(/resubmitted while you were editing/);
      expect(db.select().from(grades).where(eq(grades.studentId, studentIds[0])).all()).toEqual(before);
      expect(current(0)).toMatchObject({ id: v2.grade.id, reviewStatus: "submitted", editedBy: null });
      expect(db.select().from(mailOutbox).all().filter((m) => m.template === "review_edited")).toHaveLength(0);
    });
  });

  describe("fix round 2, item 2: Edit and approve stamps only what the reviewer saw", () => {
    const input = () => ({ taskId, studentId: studentIds[0], answers: complete(rubric, (o) => o.at(-1)!), rubricVersionId: versionId, confirmResubmit: true });

    it("the reviewer opens v1, another admin adds −5, the save is refused and nothing is written", () => {
      const v1 = submit(0);
      const seen = expectedNow(db, v1.grade.id);
      addAdjustment(db, second, taskId, studentIds[0], -5, "plagiarism suspicion", T1);
      const snapshot = {
        grades: db.select().from(grades).all(),
        audit: db.select().from(auditLog).all().length,
        mail: db.select().from(mailOutbox).all().length,
        adjustments: db.select().from(gradeAdjustments).all(),
      };
      expect(() => editAndApprove(db, first, { ...input(), openedGradeId: v1.grade.id, expected: seen }, T2)).toThrow(/changed since you opened it — reload; nothing was saved/);
      expect(db.select().from(grades).all()).toEqual(snapshot.grades);
      expect(db.select().from(auditLog).all()).toHaveLength(snapshot.audit);
      expect(db.select().from(mailOutbox).all()).toHaveLength(snapshot.mail);
      expect(db.select().from(gradeAdjustments).all()).toEqual(snapshot.adjustments);
      expect(current(0)).toMatchObject({ id: v1.grade.id, reviewStatus: "submitted", editedBy: null });
    });

    it("a reason edited by another admin with the same score is refused too; after a reload the save goes through", () => {
      const v1 = submit(0);
      setOverride(db, first, taskId, studentIds[0], 6, "appeal", T0);
      const seen = expectedNow(db, v1.grade.id);
      setOverride(db, second, taskId, studentIds[0], 6, "a different reason", T1);
      expect(() => editAndApprove(db, first, { ...input(), openedGradeId: v1.grade.id, expected: seen }, T2)).toThrow(/changed since you opened it/);
      const out = editNow(db, first, input(), T2);
      expect(out.grade).toMatchObject({ reviewStatus: "approved", editedBy: first.id });
    });

    it("an untouched grade still saves, and the approval covers the adjustments the reviewer saw", () => {
      const v1 = submit(0);
      addAdjustment(db, first, taskId, studentIds[0], 1, "bonus: extra feature", T0);
      const seen = expectedNow(db, v1.grade.id);
      const out = editAndApprove(db, first, { ...input(), openedGradeId: v1.grade.id, expected: seen }, T2);
      expect(out.grade.approvedFeedbackHash).toBe(feedbackHashOf(out.grade.commentStudent, loadScores(db, [taskId]).get(scoreKey(taskId, studentIds[0]))!));
      expect(row(0).bucket).toBe("approved");
    });
  });

  describe("fix round 2, item 3: duplicate ids in the Approve all list", () => {
    it("[s, s] approves once and writes one audit row", () => {
      submit(0);
      const [s] = previewApproveAll(db, first, taskId).approvable.map((x) => ({ gradeId: x.gradeId, final: x.final!, feedbackHash: x.feedbackHash }));
      expect(approveAll(db, first, taskId, [s, s], T1)).toMatchObject({ approved: 1 });
      expect(db.select().from(auditLog).where(eq(auditLog.action, "review.approve")).all()).toHaveLength(1);
      expect(db.select().from(auditLog).where(eq(auditLog.action, "review.approve_all")).get()?.meta).toMatchObject({ approved: 1, shown: 1 });
    });
  });

  describe("item 5: approving stamps exactly what the reviewer saw", () => {
    it("an adjustment by another admin between open and Approve → refused, nothing stamped", () => {
      const r = submit(0);
      const seen = expectedNow(db, r.grade.id);
      addAdjustment(db, second, taskId, studentIds[0], -1, "style", T1);
      expect(() => approveGrade(db, first, r.grade.id, seen, T2)).toThrow(/changed since you opened/);
      expect(current(0)).toMatchObject({ reviewStatus: "submitted", approvedFinal: null });
      // looking again and approving works
      expect(approveNow(db, first, r.grade.id, T2)).toMatchObject({ approved: true });
    });

    it("a changed reason with the same score is refused too", () => {
      const r = submit(0);
      setOverride(db, first, taskId, studentIds[0], 5, "appeal", T0);
      const seen = expectedNow(db, r.grade.id);
      setOverride(db, second, taskId, studentIds[0], 5, "another reason", T1);
      expect(() => approveGrade(db, first, r.grade.id, seen, T2)).toThrow(/changed since you opened/);
      expect(current(0).reviewStatus).toBe("submitted");
    });

    it("a changed student comment is refused too", () => {
      const r = submit(0);
      const seen = expectedNow(db, r.grade.id);
      db.update(grades).set({ commentStudent: "A comment the reviewer never read." }).where(eq(grades.id, r.grade.id)).run();
      expect(() => approveGrade(db, first, r.grade.id, seen, T2)).toThrow(/changed since you opened/);
      expect(current(0)).toMatchObject({ reviewStatus: "submitted", approvedFinal: null });
      expect(approveNow(db, first, r.grade.id, T2)).toMatchObject({ approved: true });
    });

    it("a grade submitted after the Approve all dialog opened is not approved; the listed ones are", () => {
      submit(0);
      submit(1);
      const shown = previewApproveAll(db, first, taskId).approvable.map((x) => ({ gradeId: x.gradeId, final: x.final!, feedbackHash: x.feedbackHash }));
      expect(shown).toHaveLength(2);
      submit(2); // submitted while the dialog was open
      expect(approveAll(db, first, taskId, shown, T1)).toMatchObject({ approved: 2 });
      expect(current(2).reviewStatus).toBe("submitted");
      expect(current(0).reviewStatus).toBe("approved");
      expect(db.select().from(auditLog).where(eq(auditLog.action, "review.approve")).all()).toHaveLength(2);
    });

    it("a listed grade that changed (or was resubmitted) since refuses the whole batch", () => {
      submit(0);
      submit(1);
      const shown = previewApproveAll(db, first, taskId).approvable.map((x) => ({ gradeId: x.gradeId, final: x.final!, feedbackHash: x.feedbackHash }));
      addAdjustment(db, second, taskId, studentIds[1], 1, "bonus", T1);
      expect(() => approveAll(db, first, taskId, shown, T2)).toThrow(/Nothing was approved/);
      expect(current(0).reviewStatus).toBe("submitted");
      submit(0, complete(rubric, (o) => o.at(-1)!), g1, true); // the first grade was replaced
      expect(() => approveAll(db, first, taskId, [shown[0]], T2)).toThrow(/Nothing was approved/);
    });

    it("an id that was never shown, or one of another task, cannot be smuggled in", () => {
      submit(0);
      submit(1);
      const [a] = previewApproveAll(db, first, taskId).approvable;
      const other = previewApproveAll(db, first, taskId).approvable[1];
      expect(approveAll(db, first, taskId, [{ gradeId: a.gradeId, final: a.final!, feedbackHash: a.feedbackHash }], T1)).toMatchObject({ approved: 1 });
      expect(current(1).reviewStatus).toBe("submitted");
      expect(other.gradeId).not.toBe(a.gradeId);
      expect(() => approveAll(db, first, taskId, [{ gradeId: 9999, final: 1, feedbackHash: "x" }], T1)).toThrow(/Nothing was approved/);
    });

    it("an empty list approves nothing; re-sending the same list later is a quiet no-op", () => {
      submit(0);
      expect(approveAll(db, first, taskId, [], T1)).toMatchObject({ approved: 0 });
      const shown = previewApproveAll(db, first, taskId).approvable.map((x) => ({ gradeId: x.gradeId, final: x.final!, feedbackHash: x.feedbackHash }));
      expect(approveAll(db, first, taskId, shown, T1)).toMatchObject({ approved: 1 });
      expect(approveAll(db, first, taskId, shown, T1)).toMatchObject({ approved: 0 });
    });
  });

  describe("approve all also holds grades that need a re-score", () => {
    it("lists them with the other holds and never approves them", () => {
      submit(0);
      submit(1);
      const newer = db.insert(rubricVersions).values({ ...db.select().from(rubricVersions).where(eq(rubricVersions.id, versionId)).get()!, id: undefined, version: 99, status: "published" }).returning().get();
      db.update(taskRubric).set({ rubricVersionId: newer.id }).where(eq(taskRubric.taskId, taskId)).run();
      const p = previewApproveAll(db, first, taskId);
      expect(p.approvable).toHaveLength(0);
      expect(p.held.map((h) => h.reasons)).toEqual([["graded with sheet v1 (the task uses v99)"], ["graded with sheet v1 (the task uses v99)"]]);
      expect(p.held.every((h) => h.olderSheetOnly)).toBe(true);
      expect(approveAllNow(db, first, taskId, T1)).toMatchObject({ approved: 0, held: 2 });
    });
  });

  describe("S51: grades made with an older sheet version", () => {
    let newerId: number;
    let newer: Rubric;
    /** v2 of the sheet with one question retitled (a fixed typo) — the task now uses it. */
    function useNewerSheet() {
      const old = db.select().from(rubricVersions).where(eq(rubricVersions.id, versionId)).get()!;
      const content = structuredClone(old.content) as Rubric;
      const item = content.sections.flatMap((x) => x.items).find((i) => i.type === "single_choice" && !i.role)!;
      item.title = `${item.title} (fixed)`;
      const row = db.insert(rubricVersions).values({ ...old, id: undefined, version: 2, status: "published", content: withDerivedKeys(content) }).returning().get();
      db.update(taskRubric).set({ rubricVersionId: row.id }).where(eq(taskRubric.taskId, taskId)).run();
      newerId = row.id;
      newer = getVersionForGrading(db, first, row.id);
    }
    const shown = (i: number) => ({ gradeId: current(i).id, ...expectedNow(db, current(i).id) });

    it("Approve on v1 keeps the grade on v1 and settles it: no re-score hold, audited", () => {
      submit(0);
      useNewerSheet();
      expect(row(0)).toMatchObject({ needsRescore: true, olderSheet: { graded: 1, current: 2, accepted: false, regrade: false } });
      const r = approveGrade(db, first, current(0).id, expectedNow(db, current(0).id), T1, { keepOlderSheet: true });
      expect(r).toMatchObject({ approved: true, acceptedOlderSheet: true });
      expect(current(0)).toMatchObject({ rubricVersionId: versionId, olderSheet: "accepted", reviewStatus: "approved" });
      expect(row(0)).toMatchObject({ bucket: "approved", needsRescore: false, olderSheet: { accepted: true } });
      expect(db.select().from(auditLog).where(eq(auditLog.action, "review.accept_older_sheet")).get()?.meta).toMatchObject({ graded: 1, current: 2, rubricVersionId: versionId });
    });

    it("an acceptance holds against the version in use then: assigning another one asks again", () => {
      submit(0);
      useNewerSheet();
      approveGrade(db, first, current(0).id, expectedNow(db, current(0).id), T1, { keepOlderSheet: true });
      expect(current(0).olderSheet).toBe("accepted");
      const third = db.insert(rubricVersions).values({ ...db.select().from(rubricVersions).where(eq(rubricVersions.id, newerId)).get()!, id: undefined, version: 3 }).returning().get();
      assignToTask(db, first, third.id, taskId, T1);
      expect(current(0).olderSheet).toBeNull();
      expect(row(0)).toMatchObject({ needsRescore: true, olderSheet: { graded: 1, current: 3, accepted: false } });
      expect(db.select().from(auditLog).where(eq(auditLog.action, "rubric.assign")).all().at(-1)?.meta).toMatchObject({ unaccepted: 1 });
    });

    it("a plain approve still leaves it needing a re-score; accepting later works on the approved grade", () => {
      submit(0);
      useNewerSheet();
      expect(approveNow(db, first, current(0).id, T1)).toMatchObject({ approved: true, acceptedOlderSheet: false });
      expect(row(0).needsRescore).toBe(true);
      expect(approveGrade(db, first, current(0).id, expectedNow(db, current(0).id), T1, { keepOlderSheet: true })).toMatchObject({ approved: false, acceptedOlderSheet: true });
      expect(current(0).olderSheet).toBe("accepted");
    });

    it("keepOlderSheet on a grade made with the current sheet changes nothing about the sheet", () => {
      submit(0);
      expect(approveGrade(db, first, current(0).id, expectedNow(db, current(0).id), T1, { keepOlderSheet: true })).toMatchObject({ approved: true, acceptedOlderSheet: false });
      expect(current(0).olderSheet).toBeNull();
    });

    it("Return for a regrade: the note says so, the grader must use the current sheet, and the new grade is unflagged", () => {
      submit(0);
      useNewerSheet();
      returnGrade(db, first, current(0).id, "", T1, { regrade: true });
      expect(current(0)).toMatchObject({ reviewStatus: "returned", olderSheet: "regrade", reviewNote: "Regrade with the current grading sheet (v2)." });
      expect(row(0)).toMatchObject({ bucket: "returned", olderSheet: { regrade: true } });
      const mail = db.select().from(mailOutbox).all().at(-1)!;
      expect(renderQueued(mail).text).toContain("Regrade with the current grading sheet (v2).");
      expect(db.select().from(auditLog).where(eq(auditLog.action, "review.return")).get()?.meta).toMatchObject({ regrade: { from: 1, to: 2 } });
      // keeping v1 is refused now…
      expect(() => submit(0, complete(rubric), g1, true)).toThrow(/sheet changed/);
      // …the regrade goes on v2
      const again = saveGrade(db, g1, { taskId, studentId: studentIds[0], answers: complete(newer), rubricVersionId: newerId, confirmResubmit: true }, T1);
      expect(again.grade).toMatchObject({ rubricVersionId: newerId, olderSheet: null, reviewStatus: "submitted" });
      expect(row(0)).toMatchObject({ bucket: "to_review", needsRescore: false, olderSheet: null });
    });

    it("a regrade keeps a note the reviewer adds, and is refused for a grade on the current sheet", () => {
      submit(0);
      expect(() => returnGrade(db, first, current(0).id, "", T1, { regrade: true })).toThrow(/already uses the task's current grading sheet/);
      expect(() => returnGrade(db, first, current(0).id, "  ", T1)).toThrow(/Write a note/);
      useNewerSheet();
      returnGrade(db, first, current(0).id, "Also check the timer rows.", T1, { regrade: true });
      expect(current(0).reviewNote).toBe("Regrade with the current grading sheet (v2).\nAlso check the timer rows.");
    });

    it("Edit and approve on v1 corrects the grade there and accepts it on v1", () => {
      submit(0);
      useNewerSheet();
      const comment = unitsOf(rubric).find((u) => u.role === "student_comment")!.key;
      const out = editNow(db, first, { taskId, studentId: studentIds[0], answers: { ...complete(rubric), [comment]: "Typo fixed by the reviewer." }, rubricVersionId: versionId, confirmResubmit: true }, T1);
      expect(out.grade).toMatchObject({ rubricVersionId: versionId, olderSheet: "accepted", reviewStatus: "approved" });
      expect(current(0)).toMatchObject({ olderSheet: "accepted", commentStudent: "Typo fixed by the reviewer." });
      expect(row(0)).toMatchObject({ bucket: "approved", needsRescore: false });
      expect(db.select().from(auditLog).where(eq(auditLog.action, "review.edit_approve")).get()?.meta).toMatchObject({ keptOlderSheet: true });
    });

    it("Approve all may accept the grades held only for an older sheet — only when asked", () => {
      submit(0);
      submit(1);
      useNewerSheet();
      saveGrade(db, g1, { taskId, studentId: studentIds[2], answers: complete(newer), rubricVersionId: newerId }, T0);
      const p = previewApproveAll(db, first, taskId);
      expect(p.approvable.map((r) => r.studentId)).toEqual([studentIds[2]]);
      expect(p.held.map((h) => [h.row.studentId, h.olderSheetOnly])).toEqual([
        [studentIds[0], true],
        [studentIds[1], true],
      ]);
      const all = [shown(2), shown(0), shown(1)];
      expect(() => approveAll(db, first, taskId, all, T1)).toThrow(/Nothing was approved/);
      expect(approveAll(db, first, taskId, all, T1, { acceptOlderSheet: true })).toMatchObject({ approved: 3, acceptedOlderSheet: 2, held: 0 });
      expect([0, 1, 2].map((i) => current(i).olderSheet)).toEqual(["accepted", "accepted", null]);
      expect(db.select().from(auditLog).where(eq(auditLog.action, "review.accept_older_sheet")).all()).toHaveLength(2);
    });

    it("a grade held for another reason too is never accepted by Approve all", () => {
      submit(0);
      useNewerSheet();
      db.update(allocations).set({ overrideConfirmed: true }).where(and(eq(allocations.taskId, taskId), eq(allocations.studentId, studentIds[0]))).run();
      const [held] = previewApproveAll(db, first, taskId).held;
      expect(held).toMatchObject({ olderSheetOnly: false, reasons: ["graded with sheet v1 (the task uses v2)", "rotation override"] });
      expect(() => approveAll(db, first, taskId, [shown(0)], T1, { acceptOlderSheet: true })).toThrow(/Nothing was approved/);
    });
  });

  describe("item 6: safe mode never changes real grades", () => {
    beforeEach(() => {
      setup({ safe: true });
    });
    const realGrade = (i: number) => {
      const r = submit(i);
      db.update(grades).set({ isTest: false }).where(eq(grades.id, r.grade.id)).run();
      return r;
    };

    it("approve, return and edit-and-approve refuse a real grade; nothing changes", () => {
      const r = realGrade(0);
      expect(() => approveNow(db, first, r.grade.id, T1)).toThrow("Real grades are reviewed in live mode.");
      expect(() => returnGrade(db, first, r.grade.id, "note", T1)).toThrow("Real grades are reviewed in live mode.");
      expect(() => editNow(db, first, { taskId, studentId: studentIds[0], answers: complete(rubric), rubricVersionId: versionId, confirmResubmit: true }, T1)).toThrow("Real grades are reviewed in live mode.");
      expect(db.select().from(grades).all()).toHaveLength(1);
      expect(current(0)).toMatchObject({ reviewStatus: "submitted", isTest: false });
    });

    it("approve all holds real grades with the reason and approves the test grades", () => {
      realGrade(0);
      submit(1); // a test grade
      const p = previewApproveAll(db, first, taskId);
      expect(p.approvable.map((r) => r.studentCode)).toEqual(["901002"]);
      expect(p.held.map((h) => h.reasons)).toEqual([["real grade — reviewed in live mode"]]);
      expect(approveAllNow(db, first, taskId, T1)).toMatchObject({ approved: 1, held: 1 });
      expect(current(0).reviewStatus).toBe("submitted");
    });

    it("test grades still go through the whole flow", () => {
      const r = submit(0);
      expect(approveNow(db, first, r.grade.id, T1)).toMatchObject({ approved: true });
      returnGrade(db, first, r.grade.id, "again", T1);
      expect(current(0).reviewStatus).toBe("returned");
    });
  });

  describe("L1: every Return emails its note", () => {
    it("a second Return with a new note sends a second mail", () => {
      const r = submit(0);
      returnGrade(db, first, r.grade.id, "First note", T1);
      returnGrade(db, first, r.grade.id, "Second, different note", T2);
      const mails = db.select().from(mailOutbox).all().filter((m) => m.template === "review_returned");
      expect(mails).toHaveLength(2);
      expect(renderQueued(mails[1]).text).toContain("Second, different note");
    });
  });

  describe("L3: a sheet row that failed earlier is retried when the grade is approved again", () => {
    it("an approved grade with sheetStatus failed or unknown takes the reconcile-then-retry path", async () => {
      const SHEET = "1SyntheticResponsesSheet0123456789";
      updateTaskSettings(db, first, taskId, { appendToSheet: true });
      db.update(tasks).set({ responsesSheetId: SHEET }).where(eq(tasks.id, taskId)).run();
      const a = submit(0);
      const b = submit(1);
      approveNow(db, first, a.grade.id, T1);
      approveNow(db, first, b.grade.id, T1);
      db.update(grades).set({ sheetStatus: "failed", sheetError: "503" }).where(eq(grades.id, a.grade.id)).run();
      db.update(grades).set({ sheetStatus: "unknown", sheetError: "timeout" }).where(eq(grades.id, b.grade.id)).run();
      expect(approveNow(db, first, a.grade.id, T2)).toMatchObject({ approved: false, appendPending: true });
      expect(approveNow(db, first, b.grade.id, T2)).toMatchObject({ approved: false, appendPending: true });
      expect(approveAllNow(db, first, taskId, T2).appendIds).toEqual([]); // nothing left to approve, none shown
      const header = (JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "../../fixtures/google/task-2-header.json"), "utf8")) as { values: string[][] }).values[0];
      const rows: string[][] = [];
      const port: SheetsPort = { header: async () => header, rows: async () => [header, ...rows], append: async (_id, row) => (rows.push(row), { sheetRow: rows.length + 1 }) };
      await appendApproved(db, [a.grade.id, b.grade.id], port, T2);
      expect(rows).toHaveLength(2);
      expect(db.select().from(grades).where(eq(grades.id, a.grade.id)).get()?.sheetStatus).toBe("appended");
    });
  });

  describe("L5: the nav badge is a lightweight count", () => {
    it("counts to-review and changed grades, and never touches analysis_runs, submissions or allocations", () => {
      const a = submit(0);
      submit(1);
      const c = submit(2);
      approveNow(db, first, c.grade.id, T1);
      addAdjustment(db, second, taskId, studentIds[2], 1, "bonus", T1);
      returnGrade(db, first, a.grade.id, "no", T1);
      const queries: string[] = [];
      const client = (db as unknown as { $client: { prepare: (sql: string) => unknown } }).$client;
      const original = client.prepare.bind(client);
      client.prepare = (sql: string) => (queries.push(sql), original(sql));
      try {
        expect(reviewCount(db, courseId)).toBe(2); // student 2 (to review) + student 3 (changed after approval); the returned one waits for its grader
      } finally {
        client.prepare = original;
      }
      expect(queries.length).toBeGreaterThan(0);
      expect(queries.filter((q) => /analysis_runs|"submissions"|"allocations"|rubric_versions/.test(q))).toEqual([]);
    });
  });
});


describe("describeChanges: what the grader is told about a reviewer's edit (S44)", () => {
  it("lists a corrected student code with both codes; the grader code never", () => {
    const units = unitsOf(DEMO_RUBRIC);
    const student = units.find((u) => u.role === "student_code")!;
    const grader = units.find((u) => u.role === "grader_code")!;
    expect(describeChanges(DEMO_RUBRIC, { [student.key]: "999998", [grader.key]: "900001" }, { [student.key]: "999997", [grader.key]: "900002" })).toEqual(["Student code: 999998 → 999997"]);
  });
});
