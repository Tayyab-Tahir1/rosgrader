import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { allocations, sheetGradings, users } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { pastGradingDetails, reviewableKeys } from "./details";
import { parseResponsesSheet } from "./parse";
import { applyResponses, planResponses, responsesFingerprint, UPLOAD_REF } from "./plan";
import { SYNTHETIC_SUBMISSIONS, syntheticResponsesSheet } from "./testing/fixture";
import { responsesWorld } from "./testing/world";

describe("past grading details for /queue/history", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;
  const asGrader = (id: number) => ({ id, role: "grader" as const });
  /** The fixture's rows have distinct grades: 72.5 Alpha's, 81 Bravo's, 90 the outside helper's. */
  const rowOf = (grade: number) => db.select({ id: sheetGradings.id }).from(sheetGradings).where(eq(sheetGradings.grade, grade)).get()!.id;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
    const parsed = parseResponsesSheet(syntheticResponsesSheet(SYNTHETIC_SUBMISSIONS));
    const source = { kind: "upload" as const, ref: UPLOAD_REF };
    applyResponses(db, w.admin, w.t1.id, parsed, source, { fingerprint: responsesFingerprint(planResponses(db, w.admin, w.t1.id, parsed, source)) });
  });

  it("a grader gets the comment to the student and the answers of their own gradings — never the teachers' comment", () => {
    const own = rowOf(72.5);
    const details = pastGradingDetails(db, asGrader(w.alpha.id), [own]);
    expect(details.get(own)).toMatchObject({ commentStudent: "Good structure; check the wheel spacing.", answers: expect.any(Object) });
    expect(Object.keys(details.get(own)!.answers).length).toBeGreaterThan(0);
    expect(details.get(own)).not.toHaveProperty("commentTeachers");
    expect(JSON.stringify([...details.values()])).not.toContain("Borderline on criterion 4.");
  });

  it("a grader asking for another grader's rows by id gets nothing for them", () => {
    const own = rowOf(72.5);
    const bravos = rowOf(81);
    const helpers = rowOf(90);
    const details = pastGradingDetails(db, asGrader(w.alpha.id), [own, bravos, helpers]);
    expect([...details.keys()]).toEqual([own]);
    expect(pastGradingDetails(db, asGrader(w.charlie.id), [own, bravos, helpers]).size).toBe(0);
  });

  it("admins get every requested row (still without the teachers' comment here); an inactive account gets nothing", () => {
    const ids = [rowOf(72.5), rowOf(81), rowOf(90)];
    const details = pastGradingDetails(db, w.admin, ids);
    expect(details.size).toBe(3);
    expect([...details.values()].every((d) => !("commentTeachers" in d))).toBe(true);
    db.update(users).set({ active: false }).where(eq(users.id, w.alpha.id)).run();
    expect(pastGradingDetails(db, asGrader(w.alpha.id), ids).size).toBe(0);
    expect(pastGradingDetails(db, w.admin, [])).toEqual(new Map());
  });

  it("reviewable: exactly who the review page lets in — admins everyone, a grader their allocated students", () => {
    const pairs = [
      { taskId: w.t1.id, studentId: w.s1.id },
      { taskId: w.t2.id, studentId: w.s1.id },
    ];
    expect(reviewableKeys(db, w.admin, pairs)).toEqual(new Set([`${w.t1.id}:${w.s1.id}`, `${w.t2.id}:${w.s1.id}`]));
    expect(reviewableKeys(db, asGrader(w.alpha.id), pairs).size).toBe(0);
    db.insert(allocations).values({ taskId: w.t2.id, studentId: w.s1.id, graderId: w.alpha.id, assignedBy: w.admin.id, assignedAt: w.now }).run();
    expect(reviewableKeys(db, asGrader(w.alpha.id), pairs)).toEqual(new Set([`${w.t2.id}:${w.s1.id}`]));
    // another grader's allocation opens nothing for me
    expect(reviewableKeys(db, asGrader(w.charlie.id), pairs).size).toBe(0);
    db.update(users).set({ active: false }).where(eq(users.id, w.alpha.id)).run();
    expect(reviewableKeys(db, asGrader(w.alpha.id), pairs).size).toBe(0);
  });
});
