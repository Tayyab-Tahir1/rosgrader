import { describe, expect, it } from "vitest";
import { makeCourse, makeStudents, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { memoryDb, testEnv } from "@/test/helpers";
import type { StoredAiRun } from "./run-types";
import { aiRuns } from "@/lib/db/schema";
import { AUTO_RETRY_AFTER_MS, currentAiRun, keepAiRun, keptView, onceAtATime, recentAutoFailure, rememberAutoFailure } from "./runs";

const result = (option: string): StoredAiRun => ({ suggestions: [{ key: "k", title: "Row", option, confidence: 0.8, reason: "r" }], rejected: 0, notes: [], provider: "gemini", model: "m", imagesSent: 0 });

describe("S40: the kept AI run", () => {
  it("one run per task, student and grader, reused only for the analysis it was made from", () => {
    testEnv();
    const db = memoryDb();
    const g = makeUser(db, "grader", "G", "g@example.test");
    const h = makeUser(db, "grader", "H", "h@example.test");
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 2", 2, null);
    const s = makeStudents(db, course.id, 1, 0)[0];
    const key = { taskId: t.id, studentId: s.id, userId: g.id };
    expect(currentAiRun(db, key, "analysis:1")).toBeNull();
    keepAiRun(db, key, { version: "analysis:1", analysisRunId: 1 }, result("Yes"), new Date("2026-10-08T09:00:00Z"));
    expect(currentAiRun(db, key, "analysis:1")?.result.suggestions[0].option).toBe("Yes");
    // another grader has none; a new analysis (resubmission) makes it stale
    expect(currentAiRun(db, { ...key, userId: h.id }, "analysis:1")).toBeNull();
    expect(currentAiRun(db, key, "analysis:2")).toBeNull();
    // "Run again" replaces it
    const again = keepAiRun(db, key, { version: "analysis:2", analysisRunId: 2 }, result("No"), new Date("2026-10-08T10:00:00Z"));
    expect(currentAiRun(db, key, "analysis:2")?.result.suggestions[0].option).toBe("No");
    // S41: a task without checks keys it by the submission version
    keepAiRun(db, key, { version: "files:v1", analysisRunId: 0 }, result("Yes"), new Date("2026-10-08T11:00:00Z"));
    expect(currentAiRun(db, key, "files:v1")?.result.suggestions[0].option).toBe("Yes");
    expect(currentAiRun(db, key, "files:v2")).toBeNull();
    expect(keptView(again)).toMatchObject({ provider: "gemini", ranAt: "2026-10-08T10:00:00.000Z" });
  });

  it("a second caller for the same student and grader waits for the first run instead of asking again", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const run = async () => {
      calls += 1;
      await gate;
      return calls;
    };
    const key = { taskId: 1, studentId: 2, userId: 3 };
    const a = onceAtATime(key, run);
    const b = onceAtATime(key, run);
    const other = onceAtATime({ ...key, userId: 4 }, run);
    const manual = onceAtATime(key, run, "manual");
    release();
    expect(await Promise.all([a, b, other, manual])).toEqual([3, 3, 3, 3]);
    expect(calls).toBe(3);
    // finished: the next caller runs again
    await onceAtATime(key, run);
    expect(calls).toBe(4);
  });
});

describe("S40: a failed automatic run", () => {
  it("is remembered per student, grader and analysis for an hour, so reopening doesn't ask again", () => {
    const key = { taskId: 9, studentId: 8, userId: 7 };
    const t0 = new Date("2026-10-08T09:00:00Z");
    expect(recentAutoFailure(key, "analysis:1", t0)).toBeNull();
    rememberAutoFailure(key, "analysis:1", "The provider rejected the key.", t0);
    expect(recentAutoFailure(key, "analysis:1", new Date(t0.getTime() + 59 * 60_000))).toBe("The provider rejected the key.");
    expect(recentAutoFailure(key, "analysis:2", t0)).toBeNull();
    expect(recentAutoFailure({ ...key, userId: 6 }, "analysis:1", t0)).toBeNull();
    expect(recentAutoFailure(key, "analysis:1", new Date(t0.getTime() + AUTO_RETRY_AFTER_MS))).toBeNull();
  });

  it("an unreadable kept run counts as none", () => {
    testEnv();
    const db = memoryDb();
    const g = makeUser(db, "grader", "G", "g@example.test");
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 2", 2, null);
    const s = makeStudents(db, course.id, 1, 0)[0];
    const key = { taskId: t.id, studentId: s.id, userId: g.id };
    db.insert(aiRuns).values({ ...key, analysisRunId: 1, version: "analysis:1", result: { suggestions: "?" } as never, createdAt: new Date() }).run();
    expect(currentAiRun(db, key, "analysis:1")).toBeNull();
  });
});
