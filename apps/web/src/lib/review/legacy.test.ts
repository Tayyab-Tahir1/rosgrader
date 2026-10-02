import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { openDb } from "@/lib/db/db";
import { grades } from "@/lib/db/schema";
import { addAdjustment } from "@/lib/grades/adjustments";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import { testEnv } from "@/test/helpers";
import { settleLegacyApprovals } from "./legacy";
import { feedbackHashOf, reviewBucket } from "./state";

/** Fix round 1, item 8 (L2): grades published before the review gate are approved, with their score and text hashes filled in. */
const T0 = new Date("2026-10-01T10:00:00Z");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function seed(db: ReturnType<typeof openDb>) {
  const admin = makeUser(db, "admin", "Admin", "a@example.test", T0);
  const g = makeUser(db, "grader", "Grader", "g@example.test", T0);
  const course = makeCourse(db, 1, undefined, undefined, T0);
  const task = makeTask(db, course.id, "Task 2", 2, null, T0);
  const [s1, s2] = makeStudents(db, course.id, 2, 0, T0);
  for (const s of [s1, s2]) {
    makeSubmission(db, task.id, s.id, { at: T0 });
    makeAllocation(db, task.id, s.id, g.id, T0);
  }
  const published = makeGrade(db, task.id, s1.id, g.id, 8, { at: T0, commentStudent: "Fine." });
  const unpublished = makeGrade(db, task.id, s2.id, g.id, 6, { at: T0 });
  // what migration 0016 leaves: published → approved, nothing computed yet
  db.update(grades).set({ publishedAt: T0, reviewStatus: "approved", reviewedAt: T0 }).where(eq(grades.id, published.id)).run();
  return { admin, task, published, unpublished, s1 };
}

describe("settleLegacyApprovals", () => {
  it("fills in the approved final score and hashes of published grades, so they stay publishable; unpublished ones are untouched", () => {
    testEnv();
    const db = openDb(":memory:");
    const w = seed(db);
    addAdjustment(db, { id: w.admin.id, role: "admin" }, w.task.id, w.s1.id, 1, "bonus", T0); // part of what was published
    expect(settleLegacyApprovals(db)).toBe(1);
    const g = db.select().from(grades).where(eq(grades.id, w.published.id)).get()!;
    const score = loadScores(db, [w.task.id]).get(scoreKey(w.task.id, w.s1.id))!;
    expect(g).toMatchObject({ reviewStatus: "approved", approvedFinal: 9 });
    expect(g.approvedFeedbackHash).toBe(feedbackHashOf("Fine.", score));
    expect(reviewBucket(g, score)).toBe("approved");
    expect(db.select().from(grades).where(eq(grades.id, w.unpublished.id)).get()).toMatchObject({ reviewStatus: "submitted", approvedFinal: null });
  });

  it("is idempotent and leaves history copies alone", () => {
    testEnv();
    const db = openDb(":memory:");
    const w = seed(db);
    expect(settleLegacyApprovals(db)).toBe(1);
    expect(settleLegacyApprovals(db)).toBe(0);
    const copy = db.insert(grades).values({ ...w.published, id: undefined, isCurrent: false, approvedFinal: null, approvedFeedbackHash: null }).returning().get();
    expect(settleLegacyApprovals(db)).toBe(0);
    expect(db.select().from(grades).where(eq(grades.id, copy.id)).get()?.approvedFinal).toBeNull();
  });

  it("runs when the database is opened", () => {
    testEnv();
    const dir = mkdtempSync(path.join(tmpdir(), "rg-legacy-"));
    dirs.push(dir);
    const file = path.join(dir, "rosgrader.sqlite");
    const first = openDb(file);
    const w = seed(first);
    expect(first.select().from(grades).where(eq(grades.id, w.published.id)).get()?.approvedFinal).toBeNull();
    const again = openDb(file);
    expect(again.select().from(grades).where(eq(grades.id, w.published.id)).get()).toMatchObject({ approvedFinal: 8 });
  });
});
