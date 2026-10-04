import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, graderEmailLinks, pendingGraders, sheetGradings, students, users } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { addGraderLink, removeGraderLink } from "./links";
import { parseResponsesSheet } from "./parse";
import { applyResponses, planResponses, type ResponsesSource, responsesFingerprint } from "./plan";
import { RESPONSE_CRITERIA, SYNTHETIC_SUBMISSIONS, syntheticResponsesSheet } from "./testing/fixture";
import { responsesWorld } from "./testing/world";

const parsed = (rows = SYNTHETIC_SUBMISSIONS) => parseResponsesSheet(syntheticResponsesSheet(rows));
const SOURCE = { kind: "upload" as const, ref: "upload" };

describe("responses sheet → plan → apply", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
  });

  const plan = (rows = SYNTHETIC_SUBMISSIONS) => planResponses(db, w.admin, w.t1.id, parsed(rows), SOURCE);
  const apply = (rows = SYNTHETIC_SUBMISSIONS, fingerprint = responsesFingerprint(plan(rows))) =>
    applyResponses(db, w.admin, w.t1.id, parsed(rows), SOURCE, { fingerprint });

  it("matches students by code and graders by email, then grader code, then pending grader; counts every category", () => {
    const p = plan();
    expect(p.counts).toMatchObject({ rows: 5, matched: 4, unmatchedStudent: 1, unmatchedGrader: 0, duplicates: 1, noGrade: 1, create: 4 });
    const byStudent = (id: number) => p.entries.filter((e) => e.studentId === id);
    expect(byStudent(w.s1.id).map((e) => [e.grader, e.latest])).toEqual([
      [{ kind: "user", userId: w.alpha.id, name: "Grader Alpha" }, false],
      [{ kind: "pending", pendingGraderId: w.helper.id, name: "Outside Helper" }, true],
    ]);
    expect(byStudent(w.s2.id)[0].grader).toEqual({ kind: "user", userId: w.bravo.id, name: "Grader Bravo", byCodeOnly: true });
    expect(p.samples.unmatchedStudent).toEqual([expect.stringContaining("199999")]);
    expect(p.samples.duplicates).toEqual([expect.stringContaining("100001")]);
  });

  it("keeps an unknown grader as a label, and never matches a code held only through a package name", () => {
    const p = plan([
      { ...SYNTHETIC_SUBMISSIONS[0], email: "someone.else@example.test", graderCode: "777777" },
      { ...SYNTHETIC_SUBMISSIONS[1], studentCode: "100004" },
    ]);
    expect(p.entries[0].grader).toEqual({ kind: "label", label: "someone.else@example.test" });
    expect(p.counts).toMatchObject({ unmatchedGrader: 1, unmatchedStudent: 1, matched: 1 });
  });

  it("applies in one audited transaction; re-importing changes nothing; a changed row updates its entry", () => {
    expect(apply().applied).toEqual({ created: 4, updated: 0, unchanged: 0, removed: 0 });
    const rows = db.select().from(sheetGradings).all();
    expect(rows).toHaveLength(4);
    expect(rows.find((r) => r.graderUserId === w.alpha.id && r.studentId === w.s1.id)).toMatchObject({
      grade: 72.5,
      commentTeachers: "Borderline on criterion 4.",
      source: "upload",
      sourceRef: "upload",
    });
    expect(db.select().from(auditLog).where(eq(auditLog.action, "history.import_responses")).all()).toHaveLength(1);

    expect(apply().applied).toEqual({ created: 0, updated: 0, unchanged: 4, removed: 0 });
    const changed = SYNTHETIC_SUBMISSIONS.map((s, i) => (i === 1 ? { ...s, grade: 85 } : s));
    expect(apply(changed).applied).toEqual({ created: 0, updated: 1, unchanged: 3, removed: 0 });
    expect(db.select().from(sheetGradings).where(eq(sheetGradings.studentId, w.s2.id)).get()?.grade).toBe(85);
  });

  it("refuses an apply whose dry run is stale (409 stale_dry_run) and writes nothing", () => {
    const fingerprint = responsesFingerprint(plan());
    const changed = SYNTHETIC_SUBMISSIONS.map((s, i) => (i === 0 ? { ...s, grade: 10 } : s));
    expect(() => apply(changed, fingerprint)).toThrow(expect.objectContaining({ code: "stale_dry_run" }));
    expect(db.select().from(sheetGradings).all()).toEqual([]);
    expect(db.select().from(auditLog).all()).toEqual([]);
  });

  it("a race — someone applied in between — makes the second apply stale, nothing written twice", () => {
    const fingerprint = responsesFingerprint(plan());
    apply();
    expect(() => apply(SYNTHETIC_SUBMISSIONS, fingerprint)).toThrow(expect.objectContaining({ code: "stale_dry_run" }));
    expect(db.select().from(sheetGradings).all()).toHaveLength(4);
  });

  it("rolls back entirely when a step fails (archived course) and is admin-only", () => {
    const fingerprint = responsesFingerprint(plan());
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, w.courseId)).run();
    expect(() => apply(SYNTHETIC_SUBMISSIONS, fingerprint)).toThrow(/archived/);
    expect(db.select().from(sheetGradings).all()).toEqual([]);
    const grader = { id: w.alpha.id, role: "grader" as const };
    expect(() => planResponses(db, grader, w.t1.id, parsed(), SOURCE)).toThrow(AccessDeniedError);
    expect(() => applyResponses(db, grader, w.t1.id, parsed(), SOURCE, { fingerprint })).toThrow(AccessDeniedError);
  });

  it("the plan is plain JSON (fingerprintable) and changes with the source", () => {
    expect(JSON.parse(JSON.stringify(plan()))).toEqual(plan());
    expect(responsesFingerprint(plan())).not.toBe(responsesFingerprint(planResponses(db, w.admin, w.t1.id, parsed(), { kind: "sheet", ref: "1SyntheticResponsesSheetTask1abc" })));
  });

  it("an unchanged re-import notices a change in any stored field, not only the grade", () => {
    apply();
    const teachers = SYNTHETIC_SUBMISSIONS.map((s, i) => (i === 0 ? { ...s, commentTeachers: "Changed note." } : s));
    expect(apply(teachers).applied).toMatchObject({ updated: 1, unchanged: 3 });
    const answers = teachers.map((s, i) => (i === 0 ? { ...s, answers: ["No", "No", "No"] as [string, string, string] } : s));
    expect(apply(answers).applied).toMatchObject({ updated: 1, unchanged: 3 });
    expect(db.select().from(sheetGradings).where(eq(sheetGradings.graderUserId, w.alpha.id)).all().find((r) => r.studentId === w.s1.id)).toMatchObject({
      commentTeachers: "Changed note.",
      answers: expect.objectContaining({ [RESPONSE_CRITERIA[0]]: "No" }),
    });
  });
});

describe("grader codes are a weak key (H1): never trusted against a different email", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
  });
  const plan = (rows: typeof SYNTHETIC_SUBMISSIONS) => planResponses(db, w.admin, w.t1.id, parsed(rows), SOURCE);
  const row = SYNTHETIC_SUBMISSIONS[1];

  it("email first: the email's user wins over another user's code", () => {
    const p = plan([{ ...row, email: "grader.alpha@example.test", graderCode: "900002" }]);
    expect(p.entries[0].grader).toEqual({ kind: "user", userId: w.alpha.id, name: "Grader Alpha" });
    expect(p.counts).toMatchObject({ codeOnly: 0, unmatchedGrader: 0 });
  });

  it("an email nobody has plus someone's code is not attributed: kept as a label and listed to confirm", () => {
    const p = plan([{ ...row, email: "someone.else@example.test", graderCode: "900002" }]);
    expect(p.entries[0].grader).toEqual({ kind: "label", label: "someone.else@example.test", codeMatch: { userId: w.bravo.id, name: "Grader Bravo" } });
    expect(p.counts).toMatchObject({ codeOnly: 1, unmatchedGrader: 0 });
    expect(p.samples.codeOnly).toEqual([expect.stringContaining("matched by code only — confirm")]);
  });

  it("only a 6-digit code matches: “IAPM 12” (→ 12) or a 7-digit typo match nobody", () => {
    db.update(users).set({ graderCode: "12" }).where(eq(users.id, w.charlie.id)).run();
    const p = plan([
      { ...row, graderCode: "IAPM 12" },
      { ...row, at: "06/03/2026 09:01:00", graderCode: "9000021" },
    ]);
    expect(p.entries.map((e) => e.grader.kind)).toEqual(["label", "label"]);
    expect(p.counts).toMatchObject({ unmatchedGrader: 2, codeOnly: 0 });
  });

  it("a code whose digits two users share matches nobody", () => {
    db.update(users).set({ graderCode: "IAPM900002" }).where(eq(users.id, w.charlie.id)).run();
    expect(plan([row]).entries[0].grader).toMatchObject({ kind: "label" });
  });
});

describe("the sheet is authoritative for its own rows (H2)", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
  });
  const run = (rows: typeof SYNTHETIC_SUBMISSIONS, source: ResponsesSource = SOURCE) => {
    const p = planResponses(db, w.admin, w.t1.id, parsed(rows), source);
    return applyResponses(db, w.admin, w.t1.id, parsed(rows), source, { fingerprint: responsesFingerprint(p) });
  };

  it("a row deleted from the sheet is removed; a corrected key replaces its old row instead of duplicating it", () => {
    run(SYNTHETIC_SUBMISSIONS);
    const fewer = SYNTHETIC_SUBMISSIONS.filter((_, i) => i !== 2); // the regrade row is gone
    const out = run(fewer);
    expect(out.plan.counts).toMatchObject({ remove: 1 });
    expect(out.plan.samples.remove).toEqual([expect.stringContaining("Synthetic Student 01")]);
    expect(out.applied).toMatchObject({ removed: 1, unchanged: 3 });
    expect(db.select().from(sheetGradings).all()).toHaveLength(3);

    const corrected = fewer.map((s, i) => (i === 0 ? { ...s, at: "05/03/2026 14:31:00" } : s));
    expect(run(corrected).applied).toMatchObject({ created: 1, removed: 1 });
    expect(db.select().from(sheetGradings).where(eq(sheetGradings.studentId, w.s1.id)).all()).toHaveLength(1);
  });

  it("a student no longer matched in the app (roster or code change) keeps their rows: only keys gone from the sheet are removed", () => {
    run(SYNTHETIC_SUBMISSIONS);
    db.update(students).set({ code: "654321" }).where(eq(students.id, w.s2.id)).run();
    const out = run(SYNTHETIC_SUBMISSIONS);
    expect(out.plan.counts).toMatchObject({ remove: 0, unmatchedStudent: 2 });
    expect(db.select().from(sheetGradings).where(eq(sheetGradings.studentId, w.s2.id)).all()).toHaveLength(1);
  });

  it("an upload and a sheet never remove each other's rows that they do not contain", () => {
    const SHEET = { kind: "sheet" as const, ref: "1SyntheticResponsesSheetTask1abc" };
    run([SYNTHETIC_SUBMISSIONS[0]], SHEET);
    expect(run([SYNTHETIC_SUBMISSIONS[1]]).plan.counts.remove).toBe(0);
    expect(run([SYNTHETIC_SUBMISSIONS[0]], SHEET).plan.counts.remove).toBe(0);
    expect(db.select().from(sheetGradings).all()).toHaveLength(2);
  });

  it("upload first, link the sheet later: the sync takes the rows over, so a row deleted from the sheet is removed", () => {
    const SHEET = { kind: "sheet" as const, ref: "1SyntheticResponsesSheetTask1abc" };
    run(SYNTHETIC_SUBMISSIONS);
    const takeover = run(SYNTHETIC_SUBMISSIONS, SHEET);
    expect(takeover.applied).toMatchObject({ created: 0, updated: 4, unchanged: 0, removed: 0 });
    expect(db.select().from(sheetGradings).all().every((r) => r.source === "sheet" && r.sourceRef === SHEET.ref)).toBe(true);
    expect(run(SYNTHETIC_SUBMISSIONS, SHEET).applied).toMatchObject({ updated: 0, unchanged: 4 });
    const deleted = run(SYNTHETIC_SUBMISSIONS.filter((_, i) => i !== 2), SHEET);
    expect(deleted.applied).toMatchObject({ created: 0, updated: 0, unchanged: 3, removed: 1 });
    expect(db.select().from(sheetGradings).all()).toHaveLength(3);
  });

  it("relinking to a copied sheet takes the old sheet's rows over (no duplicates) and removes the one it no longer has", () => {
    run(SYNTHETIC_SUBMISSIONS, { kind: "sheet", ref: "1SyntheticResponsesSheetTask1abc" });
    const COPY = { kind: "sheet" as const, ref: "1CopyOfTheResponsesSheet00000" };
    const out = run(SYNTHETIC_SUBMISSIONS.filter((_, i) => i !== 0), COPY);
    expect(out.applied).toMatchObject({ created: 0, updated: 3, removed: 1 });
    const rows = db.select().from(sheetGradings).all();
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.sourceRef === COPY.ref)).toBe(true);
  });

  it("an upload over sheet rows takes over the rows it contains", () => {
    run(SYNTHETIC_SUBMISSIONS, { kind: "sheet", ref: "1SyntheticResponsesSheetTask1abc" });
    expect(run(SYNTHETIC_SUBMISSIONS).applied).toMatchObject({ updated: 4, removed: 0 });
    expect(db.select().from(sheetGradings).all().every((r) => r.source === "upload")).toBe(true);
  });

  it("a code match on a row without an email is attributed, and flagged so the admin sees it", () => {
    const p = planResponses(db, w.admin, w.t1.id, parsed(SYNTHETIC_SUBMISSIONS), SOURCE);
    expect(p.entries.find((e) => e.studentId === w.s2.id)?.grader).toEqual({ kind: "user", userId: w.bravo.id, name: "Grader Bravo", byCodeOnly: true });
    expect(p.counts.codeNoEmail).toBe(1);
    expect(p.samples.codeNoEmail).toEqual([expect.stringContaining("matched Grader Bravo by grader code (no email)")]);
  });

  it("the removals are part of the dry run's fingerprint", () => {
    run(SYNTHETIC_SUBMISSIONS);
    const fewer = SYNTHETIC_SUBMISSIONS.filter((_, i) => i !== 2);
    const before = responsesFingerprint(planResponses(db, w.admin, w.t1.id, parsed(fewer), SOURCE));
    expect(planResponses(db, w.admin, w.t1.id, parsed(fewer), SOURCE).counts.remove).toBe(1);
    run(SYNTHETIC_SUBMISSIONS.filter((_, i) => i !== 3)); // someone else applied another version meanwhile
    expect(() => applyResponses(db, w.admin, w.t1.id, parsed(fewer), SOURCE, { fingerprint: before })).toThrow(expect.objectContaining({ code: "stale_dry_run" }));
  });

  it("a sheet without a grade column: one warning in the plan, no per-row “without a grade”", () => {
    const tabs = syntheticResponsesSheet();
    const numeric = tabs.numeric.map((r, i) => (i === 0 ? [...r.slice(0, -1), "Remarks"] : [...r.slice(0, -1), ""]));
    const p = planResponses(db, w.admin, w.t1.id, parseResponsesSheet({ responses: tabs.responses, numeric }), SOURCE);
    expect(p.warnings).toEqual(["No grade column found in the Numeric tab"]);
    expect(p.counts.noGrade).toBe(0);
    expect(p.samples.noGrade).toEqual([]);
  });
});

describe("grader email links in the plan (S26b)", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
  });
  const ALIAS = { ...SYNTHETIC_SUBMISSIONS[0], email: "short.alias@example.test", graderCode: "" };
  const plan = (rows = [ALIAS]) => planResponses(db, w.admin, w.t1.id, parsed(rows), SOURCE);
  const apply = (rows = [ALIAS]) => applyResponses(db, w.admin, w.t1.id, parsed(rows), SOURCE, { fingerprint: responsesFingerprint(plan(rows)) });

  it("an unmatched sheet email is offered for linking; once linked to a user the dry run matches it, and apply attributes it", () => {
    const before = plan();
    expect(before.entries[0].grader).toEqual({ kind: "label", label: "short.alias@example.test" });
    expect(before.unmatchedEmails).toEqual(["short.alias@example.test"]);
    addGraderLink(db, w.admin, { email: "Short.Alias@example.test", target: { kind: "user", userId: w.bravo.id } }, w.now);
    const after = plan();
    expect(after.entries[0].grader).toEqual({ kind: "user", userId: w.bravo.id, name: "Grader Bravo" });
    expect(after.unmatchedEmails).toEqual([]);
    expect(responsesFingerprint(after)).not.toBe(responsesFingerprint(before));
    apply();
    expect(db.select().from(sheetGradings).get()).toMatchObject({ graderUserId: w.bravo.id, graderLabel: "Grader Bravo" });
  });

  it("a link to an Excel name attributes to the pending grader; removing the link makes the rows labels again on the next import", () => {
    addGraderLink(db, w.admin, { email: ALIAS.email, target: { kind: "pending", pendingGraderId: w.helper.id } }, w.now);
    apply();
    expect(db.select().from(sheetGradings).get()).toMatchObject({ pendingGraderId: w.helper.id, graderUserId: null });
    removeGraderLink(db, w.admin, db.select().from(graderEmailLinks).get()!.id, w.now);
    expect(apply().applied).toMatchObject({ updated: 1 });
    expect(db.select().from(sheetGradings).get()).toMatchObject({ pendingGraderId: null, graderUserId: null, graderLabel: "short.alias@example.test" });
  });

  it("an account's own email cannot be linked to someone else: it keeps matching its account", () => {
    expect(() => addGraderLink(db, w.admin, { email: "grader.alpha@example.test", target: { kind: "user", userId: w.bravo.id } }, w.now)).toThrow(/already/);
    expect(plan([SYNTHETIC_SUBMISSIONS[0]]).entries[0].grader).toMatchObject({ userId: w.alpha.id });
  });

  it("an account email nobody vouched for (a Moodle profile email) does not match by itself; an admin's link does", () => {
    db.update(users).set({ email: ALIAS.email, emailVouched: false }).where(eq(users.id, w.charlie.id)).run();
    expect(plan().entries[0].grader).toEqual({ kind: "label", label: "short.alias@example.test" });
    expect(plan().unmatchedEmails).toEqual(["short.alias@example.test"]);
    addGraderLink(db, w.admin, { email: ALIAS.email, target: { kind: "user", userId: w.bravo.id } }, w.now);
    expect(plan().entries[0].grader).toEqual({ kind: "user", userId: w.bravo.id, name: "Grader Bravo" });
  });

  it("an unvouched account (e.g. a Moodle-path bootstrap admin) can still be linked to its own email by an admin", () => {
    db.update(users).set({ email: ALIAS.email, emailVouched: false }).where(eq(users.id, w.charlie.id)).run();
    addGraderLink(db, w.admin, { email: ALIAS.email, target: { kind: "user", userId: w.charlie.id } }, w.now);
    expect(plan().entries[0].grader).toEqual({ kind: "user", userId: w.charlie.id, name: "Grader Charlie" });
  });

  it("a link to another course's workbook name does not apply here", () => {
    const other = db.insert(courses).values({ moodleCourseId: 4243, name: "Other (synthetic)", createdAt: w.now }).returning().get();
    const elsewhere = db.insert(pendingGraders).values({ courseId: other.id, excelName: "Laura", nameKey: "laura", createdAt: w.now }).returning().get();
    addGraderLink(db, w.admin, { email: ALIAS.email, target: { kind: "pending", pendingGraderId: elsewhere.id } }, w.now);
    expect(plan().entries[0].grader).toEqual({ kind: "label", label: "short.alias@example.test" });
  });
});
