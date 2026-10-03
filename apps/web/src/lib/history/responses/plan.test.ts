import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, sheetGradings } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { parseResponsesSheet } from "./parse";
import { applyResponses, planResponses, responsesFingerprint } from "./plan";
import { SYNTHETIC_SUBMISSIONS, syntheticResponsesSheet } from "./testing/fixture";
import { responsesWorld } from "./testing/world";

const parsed = (rows = SYNTHETIC_SUBMISSIONS) => parseResponsesSheet(syntheticResponsesSheet(rows));
const SOURCE = { kind: "upload" as const, ref: "a".repeat(64) };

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
    expect(byStudent(w.s2.id)[0].grader).toEqual({ kind: "user", userId: w.bravo.id, name: "Grader Bravo" });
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
    expect(apply().applied).toEqual({ created: 4, updated: 0, unchanged: 0 });
    const rows = db.select().from(sheetGradings).all();
    expect(rows).toHaveLength(4);
    expect(rows.find((r) => r.graderUserId === w.alpha.id && r.studentId === w.s1.id)).toMatchObject({
      grade: 72.5,
      commentTeachers: "Borderline on criterion 4.",
      source: "upload",
      sourceRef: SOURCE.ref,
    });
    expect(db.select().from(auditLog).where(eq(auditLog.action, "history.import_responses")).all()).toHaveLength(1);

    expect(apply().applied).toEqual({ created: 0, updated: 0, unchanged: 4 });
    const changed = SYNTHETIC_SUBMISSIONS.map((s, i) => (i === 1 ? { ...s, grade: 85 } : s));
    expect(apply(changed).applied).toEqual({ created: 0, updated: 1, unchanged: 3 });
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
    expect(responsesFingerprint(plan())).not.toBe(responsesFingerprint(planResponses(db, w.admin, w.t1.id, parsed(), { kind: "upload", ref: "b".repeat(64) })));
  });
});
