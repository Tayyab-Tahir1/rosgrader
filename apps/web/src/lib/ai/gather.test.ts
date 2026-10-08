import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { makeAllocation, makeCourse, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { analysisRuns, referenceFiles, rubricVersions, tasks } from "@/lib/db/schema";
import { submissionDir } from "@/lib/files/paths";
import { assignFixtureRubric } from "@/lib/grades/testing/rubric";
import { rubricSchema, unitsOf } from "@/lib/rubrics/model";
import { memoryDb, testEnv } from "@/test/helpers";
import { aiRunVersion, gatherReviewMaterial, redactionContext } from "./gather";
import { LIMITS } from "./prompt";
import { redactText } from "./redact";

describe("fix round 1, item 3: the redaction context covers the whole course", () => {
  it("lists every other student of the course (code, name, email) and both people involved", () => {
    testEnv();
    const db = memoryDb();
    const grader = makeUser(db, "grader", "Grader Alpha", "grader.alpha@example.test");
    const course = makeCourse(db, 1);
    const other = makeCourse(db, 2);
    const studs = makeStudents(db, course.id, 4, 100);
    const elsewhere = makeStudents(db, other.id, 1, 900)[0];
    const ctx = redactionContext(db, studs[0], grader.id, course.id);
    expect(ctx.student).toMatchObject({ fullName: "Student 01", code: studs[0].code });
    expect(ctx.grader).toMatchObject({ fullName: "Grader Alpha" });
    expect(ctx.others?.map((o) => o.code).sort()).toEqual([studs[1].code, studs[2].code, studs[3].code].sort());
    expect(ctx.others?.some((o) => o.code === studs[0].code)).toBe(false);
    expect(ctx.others?.some((o) => o.code === elsewhere.code)).toBe(false);

    // a teammate's code and name in the submission are redacted, and so is the student's own email handle
    const text = `# copied from ${studs[2].fullName} (${studs[2].code}); owner ${studs[0].email!.split("@")[0]}`;
    const out = redactText(text, ctx);
    expect(out).not.toContain(studs[2].code!);
    expect(out).not.toContain("Student 03");
    expect(out).not.toContain(studs[0].email!.split("@")[0]);
  });
});

describe("S40: what an AI run is asked about", () => {
  it("rows that need the grader first, then the checker's single answers least confident first; multi-choice answers stay the checker's", async () => {
    testEnv();
    const db = memoryDb();
    const admin = makeUser(db, "admin", "Admin", "admin@example.test");
    const grader = makeUser(db, "grader", "Grader Alpha", "grader.alpha@example.test");
    const course = makeCourse(db, 1);
    const task = makeTask(db, course.id, "Task 2", 2, null);
    const student = makeStudents(db, course.id, 1, 0)[0];
    const sub = makeSubmission(db, task.id, student.id);
    makeAllocation(db, task.id, student.id, grader.id);
    const versionId = assignFixtureRubric(db, { id: admin.id, role: "admin" }, task.id);
    const rubric = rubricSchema.parse(db.select().from(rubricVersions).where(eq(rubricVersions.id, versionId)).get()!.content);
    const choice = unitsOf(rubric).filter((u) => u.options.length > 0 && u.kind !== "multi_choice" && u.role !== "grader_code" && u.role !== "student_code");
    const multi = unitsOf(rubric).find((u) => u.kind === "multi_choice");
    const [sure, unsure, guess] = choice;
    const row = (u: (typeof choice)[number], answer: string, confidence: number, basis: "auto" | "needs_human") => ({ item_title: u.title, row: u.row, row_key: u.key, row_key_norm: u.keyNorm, answer, confidence, basis, check_ids: [], explanation: "" });
    const report = {
      schema_version: "1",
      status: "ok",
      task_id: "task-2",
      checks: [],
      similarity: [],
      rubric: [row(sure, sure.options[0].label, 0.95, "auto"), row(unsure, unsure.options[1].label, 0.6, "auto"), row(guess, guess.options[0].label, 0.3, "needs_human"), ...(multi ? [row(multi, multi.options[0].label, 0.9, "auto")] : [])],
    };
    const run = db.insert(analysisRuns).values({ submissionId: sub.id, versionHash: sub.versionHash!, status: "done", report, startedAt: new Date(), finishedAt: new Date() }).returning().get();
    const dataDir = mkdtempSync(path.join(tmpdir(), "rg-gather-"));
    try {
      const m = await gatherReviewMaterial(db, dataDir, { id: grader.id, role: "grader" }, task.id, student.id);
      expect(m.analysisRunId).toBe(run.id);
      const keys = m.rows.map((r) => r.key);
      const needsCount = choice.length - 2;
      const asked = Math.min(choice.length, LIMITS.rowsPerRequest * LIMITS.maxRequests);
      expect(m.rows).toHaveLength(asked);
      expect(m.rows.slice(0, Math.min(needsCount, asked)).every((r) => r.checker === undefined)).toBe(true);
      expect(keys).toContain(guess.key);
      if (asked === choice.length) {
        expect(keys.slice(-2)).toEqual([unsure.key, sure.key]);
        expect(m.rows.at(-2)!.checker).toEqual({ option: unsure.options[1].label, confidence: 0.6 });
        expect(m.notes).toEqual([]);
      } else {
        expect(m.notes[0]).toMatch(/not asked \(limit of 30\)/);
      }
      if (multi) expect(keys).not.toContain(multi.key);
      expect(Object.keys(m.keyByRowId)).toHaveLength(asked);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("S41: a task without checks", () => {
  it("is run on the files alone once they are here, with the form's instructions, help texts and the task's reference", async () => {
    testEnv();
    const db = memoryDb();
    const admin = makeUser(db, "admin", "Admin", "admin@example.test");
    const grader = makeUser(db, "grader", "Grader Alpha", "grader.alpha@example.test");
    const course = makeCourse(db, 1);
    const task = makeTask(db, course.id, "Task 3.2", 3, null);
    const student = makeStudents(db, course.id, 1, 0)[0];
    const sub = makeSubmission(db, task.id, student.id);
    makeAllocation(db, task.id, student.id, grader.id);
    assignFixtureRubric(db, { id: admin.id, role: "admin" }, task.id, "task-3.2");
    db.insert(referenceFiles).values({ courseId: course.id, path: "launch/task3/task3_2.launch.py", text: "L" }).run();
    db.insert(referenceFiles).values({ courseId: course.id, path: "launch/task4/task4_1.launch.py", text: "other" }).run();
    const dataDir = mkdtempSync(path.join(tmpdir(), "rg-gather-"));
    const actor = { id: grader.id, role: "grader" as const };
    try {
      await expect(gatherReviewMaterial(db, dataDir, actor, task.id, student.id)).rejects.toThrow(/files aren't here yet/);
      const dir = submissionDir(dataDir, task.id, student.moodleUserId!, sub.versionHash!);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, sub.files![0].name), Buffer.alloc(2048));
      const m = await gatherReviewMaterial(db, dataDir, actor, task.id, student.id);
      expect(m.version).toBe(aiRunVersion(db, task.id, `files:${sub.versionHash}`));
      expect(m.version).toMatch(/^files:.+;sheet:\d+;ref:[0-9a-f]{16}$/);
      expect(m.analysisRunId).toBe(0);
      expect(m.rows.length).toBeGreaterThan(0);
      expect(m.rows.every((r) => r.checker === undefined && r.evidence.length === 0)).toBe(true);
      expect(m.instructions.join("\n")).toContain("colcon build");
      expect(m.rows.find((r) => r.help?.includes("only if they are defined"))).toBeTruthy();
      expect(m.reference).toEqual([{ path: "launch/task3/task3_2.launch.py", text: "L" }]);
      // a task with checks still waits for its analysis
      db.update(tasks).set({ specId: "task-3.2" }).where(eq(tasks.id, task.id)).run();
      await expect(gatherReviewMaterial(db, dataDir, actor, task.id, student.id)).rejects.toThrow(/Run the analysis first/);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
