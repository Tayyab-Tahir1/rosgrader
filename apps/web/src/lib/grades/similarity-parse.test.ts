import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeAnalysis, makeCourse, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import type { Db } from "@/lib/db/db";
import { analysisRuns } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";

const parsed = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/checker-client/report", async (original) => {
  const real = await original<typeof import("@/lib/checker-client/report")>();
  return {
    ...real,
    parseReport: (value: unknown) => {
      parsed.count += 1;
      return real.parseReport(value);
    },
  };
});

const { copyBadges, similarityPairs } = await import("./similarity");

describe("the lists read only the current analysis of each submission", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    parsed.count = 0;
  });

  function course() {
    const admin = makeUser(db, "admin", "Admin", "a@example.test");
    const c = makeCourse(db, 1);
    const t = makeTask(db, c.id, "Task 2", 2, null);
    const people = makeStudents(db, c.id, 4, 0);
    const subs = people.map((p) => makeSubmission(db, t.id, p.id, { version: `v-${p.id}` }));
    return { admin: { id: admin.id, role: "admin" as const }, t, people, subs };
  }

  it("parses one report per analysed submission, however many older runs there are", () => {
    const { admin, t, people, subs } = course();
    const rows = { pass: 1, fail: 0, needsHuman: 0 };
    for (const [i, sub] of subs.entries()) {
      // two old runs of earlier versions, a failed run, and two done runs of the current version (the newer one counts)
      for (const old of ["v-old-1", "v-old-2"]) makeAnalysis(db, { id: sub.id, versionHash: old }, rows);
      const failed = makeAnalysis(db, sub, rows);
      db.update(analysisRuns).set({ status: "failed" }).where(eq(analysisRuns.id, failed.id)).run();
      makeAnalysis(db, sub, rows, i === 0 ? [{ studentId: people[1].id, score: 0.2 }] : []);
      makeAnalysis(db, sub, rows, i === 0 ? [{ studentId: people[1].id, score: 0.9 }] : []);
    }
    parsed.count = 0;
    const badges = copyBadges(db, admin, t.id);
    expect(parsed.count).toBe(4);
    expect(badges.get(people[0].id)?.size).toBe(2); // the newer run (0.9) is the one read
    parsed.count = 0;
    expect(similarityPairs(db, admin, t.id).analysed).toBe(4);
    expect(parsed.count).toBe(4);
  });
});
