import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError, type Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { appSettings, auditLog, courses, grades, meetings, publishLog, rubricVersions, students, tasks } from "@/lib/db/schema";
import { addAdjustment, removeAdjustment, setOverride } from "@/lib/grades/adjustments";
import { MoodleClient } from "@/lib/moodle/client";
import { createFakeMoodle, FAKE_BASE_URL, GOOD_TOKEN, loadCourseFixture } from "@/lib/moodle/testing/fake-moodle";
import { assignToTask, editRubric, publishVersion } from "@/lib/rubrics/repo";
import { assignFixtureRubric } from "@/lib/grades/testing/rubric";
import { fixedSafety } from "@/lib/safety/runtime";
import { MODE_KEY } from "@/lib/safety/mode";
import { returnGrade } from "@/lib/review/review";
import { setReviewer } from "@/lib/review/reviewer";
import { approveNow, markApproved } from "@/lib/review/testing";
import { memoryDb, testEnv } from "@/test/helpers";
import { applyPublish } from "./apply";
import { assignmentInfo, moodlePort } from "./moodle-port";
import { buildPublishPreview, summarize } from "./preview";
import { buildFeedback } from "./feedback";
import { setPublishMinMeetingScore, setPublishRequiresMeeting } from "./settings";
import type { AssignmentInfo } from "./types";

const POINTS: AssignmentInfo = { assignId: 502, maxGrade: 10, kind: "points", markingWorkflow: false };
const T0 = new Date("2026-10-01T10:00:00Z");

interface World {
  db: Db;
  admin: Actor;
  taskId: number;
  studentIds: number[];
  graderId: number;
  moodle: ReturnType<typeof moodleStack>;
}

/** Real MoodleClient + moodlePort over the in-memory fake Moodle; `failUsers` makes those saves fail. */
function moodleStack(opts: { safe?: boolean; sandbox?: number[]; grade?: number; workflow?: boolean } = {}) {
  const course = loadCourseFixture("course-37892-2026-autumn");
  for (const a of course.assignments as unknown as Record<string, unknown>[]) {
    a.grade = opts.grade ?? 10;
    a.markingworkflow = opts.workflow ? 1 : 0;
  }
  const fake = createFakeMoodle([course]);
  const failUsers = new Set<number>();
  const refuseUsers = new Set<number>();
  const saves: URLSearchParams[] = [];
  const fetch: typeof fake.fetch = async (url, init) => {
    const params = new URLSearchParams(String(init?.body ?? ""));
    if (params.get("wsfunction") === "mod_assign_save_grade") {
      saves.push(params);
      if (refuseUsers.has(Number(params.get("userid")))) {
        return new Response(JSON.stringify({ exception: "moodle_exception", errorcode: "invalidtoken", message: "Invalid token - token expired" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (failUsers.has(Number(params.get("userid")))) {
        fake.calls.push({ fn: "mod_assign_save_grade", params });
        return new Response(JSON.stringify({ exception: "moodle_exception", errorcode: "invalidparameter", message: "Invalid parameter value detected" }), { status: 200, headers: { "content-type": "application/json" } });
      }
    }
    return fake.fetch(url, init);
  };
  const client = new MoodleClient({ baseUrl: FAKE_BASE_URL, fetch, safety: fixedSafety(opts.safe ?? false, { courses: opts.sandbox ?? [] }) });
  return { fake, client, port: moodlePort(client, GOOD_TOKEN), failUsers, refuseUsers, saves, writes: () => fake.calls.filter((c) => c.fn === "mod_assign_save_grade").length };
}

function world(opts: { safe?: boolean; sandbox?: number[]; grade?: number; workflow?: boolean } = {}): World {
  testEnv();
  const db = memoryDb({ safe: opts.safe });
  const admin = makeUser(db, "admin", "Admin", "a@example.test");
  const g = makeUser(db, "grader", "Grader Alpha", "g@example.test");
  const course = makeCourse(db, 37892);
  const t = makeTask(db, course.id, "Task 2", 2, null, T0);
  db.update(tasks).set({ assignId: 502 }).where(eq(tasks.id, t.id)).run();
  const studs = makeStudents(db, course.id, 4, 1000, T0);
  studs.forEach((s) => {
    makeSubmission(db, t.id, s.id, { at: T0, late: false });
    makeAllocation(db, t.id, s.id, g.id, T0);
  });
  // 1001..1004 graded 8, 7.5, 6, 9
  // the reviewing admin (the only admin here) approved all four: only approved grades are publishable
  [8, 7.5, 6, 9].forEach((p, i) => markApproved(db, makeGrade(db, t.id, studs[i].id, g.id, p, { commentStudent: `Comment ${i + 1}` }).id, admin.id));
  return { db, admin: { id: admin.id, role: "admin" }, taskId: t.id, studentIds: studs.map((s) => s.id), graderId: g.id, moodle: moodleStack(opts) };
}

/** The reviewer approves every current grade again (after an adjustment or override changed a final score). */
const reapprove = (w: World) => w.db.select().from(grades).where(eq(grades.isCurrent, true)).all().forEach((g) => markApproved(w.db, g.id, w.admin.id));

const statuses = (w: World, a: AssignmentInfo = POINTS) => buildPublishPreview(w.db, w.admin, w.taskId, a).rows.map((r) => [r.name, r.status]);

describe("publish preview", () => {
  it("lists every student with final score, comment and status", () => {
    const w = world();
    const extra = makeStudents(w.db, 1, 1, 2000, T0)[0];
    w.db.update(students).set({ fullName: "Student Ungraded" }).where(eq(students.id, extra.id)).run();
    makeSubmission(w.db, w.taskId, extra.id, { at: T0, late: false }); // submitted, never graded
    addAdjustment(w.db, w.admin, w.taskId, w.studentIds[0], 1.5, "bonus: extra feature");
    reapprove(w);
    const p = buildPublishPreview(w.db, w.admin, w.taskId, POINTS);
    expect(p).toMatchObject({ mode: "apply", readOnly: false, courseMoodleId: 37892, assignId: 502 });
    const by = new Map(p.rows.map((r) => [r.name, r]));
    expect(by.get("Student 01")).toMatchObject({ score: 9.5, feedback: "Comment 1", status: "ready", moodleUserId: 1001 });
    expect(by.get("Student 01")?.score).toBe(9.5);
    expect(p.rows.find((r) => r.status === "no_grade")).toMatchObject({ detail: "No grade yet", score: null });
    expect(summarize(p.rows)).toMatchObject({ ready: 4, no_grade: 1 });
  });

  it("blocks what Moodle would refuse: no Moodle id, above the maximum, scale or ungraded assignments", () => {
    const w = world();
    w.db.update(students).set({ moodleUserId: null }).where(eq(students.id, w.studentIds[1])).run();
    w.db.update(grades).set({ points: 11 }).where(eq(grades.studentId, w.studentIds[2])).run(); // above max 10
    const rows = new Map(statuses(w) as [string, string][]);
    expect(rows.get("Student 02")).toBe("no_moodle_id");
    expect(rows.get("Student 03")).toBe("out_of_range");
    const others = (a: AssignmentInfo) => statuses(w, a).filter(([n]) => n !== "Student 02");
    expect(others({ ...POINTS, kind: "scale", maxGrade: null }).every(([, s]) => s === "not_gradable")).toBe(true);
    expect(others({ ...POINTS, kind: "none", maxGrade: null }).every(([, s]) => s === "not_gradable")).toBe(true);
  });

  it("flags grades made with an older sheet version as needing a re-score", () => {
    const w = world();
    const versionId = assignFixtureRubric(w.db, w.admin, w.taskId);
    w.db.update(grades).set({ rubricVersionId: versionId }).where(eq(grades.studentId, w.studentIds[0])).run();
    const rubricId = w.db.select().from(rubricVersions).where(eq(rubricVersions.id, versionId)).get()!.rubricId;
    const newer = editRubric(w.db, w.admin, rubricId).versionId;
    publishVersion(w.db, w.admin, newer);
    assignToTask(w.db, w.admin, newer, w.taskId);
    const p = buildPublishPreview(w.db, w.admin, w.taskId, POINTS);
    expect(p.rows.find((r) => r.name === "Student 01")).toMatchObject({ status: "needs_rescore", detail: expect.stringContaining("re-score") });
    // S51: once the reviewer accepted it on its own version, it publishes like any approved grade
    w.db.update(grades).set({ olderSheet: "accepted" }).where(eq(grades.studentId, w.studentIds[0])).run();
    expect(buildPublishPreview(w.db, w.admin, w.taskId, POINTS).rows.find((r) => r.name === "Student 01")).toMatchObject({ status: "ready" });
    // a pending regrade is still held
    w.db.update(grades).set({ olderSheet: "regrade" }).where(eq(grades.studentId, w.studentIds[0])).run();
    expect(buildPublishPreview(w.db, w.admin, w.taskId, POINTS).rows.find((r) => r.name === "Student 01")).toMatchObject({ status: "needs_rescore" });
  });

  it("is admin-only", () => {
    const w = world();
    const grader = makeUser(w.db, "grader", "G2", "g2@example.test");
    expect(() => buildPublishPreview(w.db, { id: grader.id, role: "grader" }, w.taskId, POINTS)).toThrow(AccessDeniedError);
  });
});

describe("feedback", () => {
  const parts = { comment: "Nice work.", adjustments: [{ points: 1.5, reason: "bonus: extra feature", kind: "manual" as const }, { points: -1, reason: "late penalty: 1 day late", kind: "late_penalty" as const }], override: null };
  it("is just the comment unless adjustments are included", () => {
    expect(buildFeedback(parts, false)).toBe("Nice work.");
  });
  it("lists the adjustments with their reasons when asked", () => {
    expect(buildFeedback(parts, true)).toBe("Nice work.\n\nAdjustments:\n+1.5 — bonus: extra feature\n−1 — late penalty: 1 day late");
    expect(buildFeedback({ ...parts, adjustments: [], override: { value: 7, reason: "appeal decision" } }, true)).toContain("Final score set to 7 — appeal decision");
  });
});

describe("apply (live)", () => {
  it("saves each ready student with applytoall=0 and the comment, records the log and publishedAt", async () => {
    const w = world();
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(r).toMatchObject({ mode: "apply", sent: 4, failed: 0, dryRun: 0 });
    expect(w.moodle.saves).toHaveLength(4);
    const first = w.moodle.saves.find((p) => p.get("userid") === "1001")!;
    expect(first.get("assignmentid")).toBe("502");
    expect(first.get("grade")).toBe("8");
    expect(first.get("applytoall")).toBe("0");
    expect(first.get("workflowstate")).toBe("");
    expect(first.get("plugindata[assignfeedbackcomments_editor][text]")).toBe("Comment 1");
    expect(w.db.select().from(grades).all().every((g) => g.publishedAt !== null)).toBe(true);
    expect(w.db.select().from(publishLog).all().map((l) => l.status)).toEqual(["sent", "sent", "sent", "sent"]);
    expect(w.db.select().from(auditLog).all().map((a) => a.action)).toContain("publish.apply");
  });

  it("one failing student does not stop the others; the retry sends only that one", async () => {
    const w = world();
    w.moodle.failUsers.add(1002);
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(r).toMatchObject({ sent: 3, failed: 1 });
    expect(r.results.find((x) => x.status === "failed")).toMatchObject({ name: "Student 02", error: expect.stringContaining("Invalid parameter") });
    const afterFirst = buildPublishPreview(w.db, w.admin, w.taskId, POINTS);
    expect(afterFirst.rows.find((x) => x.name === "Student 02")).toMatchObject({ status: "ready", lastError: expect.stringContaining("Invalid parameter") });
    expect(afterFirst.rows.filter((x) => x.status === "published")).toHaveLength(3);
    expect(w.db.select().from(grades).where(eq(grades.studentId, w.studentIds[1])).get()?.publishedAt).toBeNull();

    w.moodle.failUsers.clear();
    const before = w.moodle.saves.length;
    const retry = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, new Date(T0.getTime() + 1000));
    expect(retry).toMatchObject({ sent: 1, failed: 0, skipped: 3 });
    expect(w.moodle.saves.length - before).toBe(1);
    expect(w.moodle.saves.at(-1)?.get("userid")).toBe("1002");
  });

  it("is idempotent and re-publishes only what changed", async () => {
    const w = world();
    await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    const again = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(again).toMatchObject({ sent: 0, skipped: 4 });
    expect(w.moodle.saves).toHaveLength(4);
    addAdjustment(w.db, w.admin, w.taskId, w.studentIds[2], -1, "late handing in of the report");
    reapprove(w);
    const p = buildPublishPreview(w.db, w.admin, w.taskId, POINTS);
    expect(p.rows.find((r) => r.name === "Student 03")).toMatchObject({ status: "changed", detail: "Changed since published (6 → 5)" });
    const third = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(third).toMatchObject({ sent: 1 });
    expect(w.moodle.saves.at(-1)?.get("grade")).toBe("5");
  });

  it("includes the adjustments in the comment only when ticked (a changed comment re-publishes)", async () => {
    const w = world();
    addAdjustment(w.db, w.admin, w.taskId, w.studentIds[0], 1, "bonus: extra feature");
    reapprove(w);
    await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(w.moodle.saves.find((p) => p.get("userid") === "1001")?.get("plugindata[assignfeedbackcomments_editor][text]")).toBe("Comment 1");
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port, includeAdjustments: true }, T0);
    expect(r.sent).toBe(1);
    expect(w.moodle.saves.at(-1)?.get("plugindata[assignfeedbackcomments_editor][text]")).toBe("Comment 1\n\nAdjustments:\n+1 — bonus: extra feature");
  });

  it("uses an override as the score", async () => {
    const w = world();
    setOverride(w.db, w.admin, w.taskId, w.studentIds[3], 5, "appeal decision");
    reapprove(w);
    await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port, studentIds: [w.studentIds[3]] }, T0);
    expect(w.moodle.saves).toHaveLength(1);
    expect(w.moodle.saves[0].get("grade")).toBe("5");
  });

  it("marking workflow: the state is only sent when the assignment uses it", async () => {
    const plain = world();
    await applyPublish(plain.db, plain.admin, { taskId: plain.taskId, assignment: POINTS, port: plain.moodle.port, workflowState: "released", studentIds: [plain.studentIds[0]] }, T0);
    expect(plain.moodle.saves[0].get("workflowstate")).toBe("");
    const wf = world({ workflow: true });
    const info = await wf.moodle.port.assignment(37892, 502);
    expect(info.markingWorkflow).toBe(true);
    await applyPublish(wf.db, wf.admin, { taskId: wf.taskId, assignment: info, port: wf.moodle.port, studentIds: [wf.studentIds[0]] }, T0);
    expect(wf.moodle.saves[0].get("workflowstate")).toBe("");
    await applyPublish(wf.db, wf.admin, { taskId: wf.taskId, assignment: info, port: wf.moodle.port, workflowState: "released", studentIds: [wf.studentIds[1]] }, T0);
    expect(wf.moodle.saves[1].get("workflowstate")).toBe("released");
  });

  it("reads the grade maximum and scale from the Moodle assignment", async () => {
    expect(await world({ grade: 20 }).moodle.port.assignment(37892, 502)).toMatchObject({ kind: "points", maxGrade: 20 });
    expect(await world({ grade: -3 }).moodle.port.assignment(37892, 502)).toMatchObject({ kind: "scale", maxGrade: null });
    expect(await world({ grade: 0 }).moodle.port.assignment(37892, 502)).toMatchObject({ kind: "none" });
    expect(() => assignmentInfo({ courses: [{ id: 37892, assignments: [] }] }, 37892, 502)).toThrow(/doesn't list/);
  });

  it("refuses archived courses and non-admins", async () => {
    const w = world();
    w.db.update(courses).set({ status: "archived" }).run();
    await expect(applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port })).rejects.toThrow(/archived/);
    expect(w.moodle.saves).toHaveLength(0);
    const grader = makeUser(w.db, "grader", "G2", "g2@example.test");
    await expect(applyPublish(w.db, { id: grader.id, role: "grader" }, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port })).rejects.toThrow(AccessDeniedError);
  });
});

describe("safe mode: dry run", () => {
  it("records what would be sent per student, sets no publishedAt and never contacts Moodle", async () => {
    const w = world({ safe: true });
    const p = buildPublishPreview(w.db, w.admin, w.taskId, POINTS);
    expect(p.mode).toBe("dry_run");
    expect(p.rows.every((r) => r.status === "ready")).toBe(true); // the full preview is still shown
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(r).toMatchObject({ mode: "dry_run", dryRun: 4, sent: 0, failed: 0 });
    expect(w.moodle.fake.calls).toHaveLength(0);
    expect(w.moodle.saves).toHaveLength(0);
    expect(w.db.select().from(grades).all().every((g) => g.publishedAt === null)).toBe(true);
    const logs = w.db.select().from(publishLog).all();
    expect(logs).toHaveLength(4);
    expect(logs.every((l) => l.dryRun && l.status === "dry_run")).toBe(true);
    expect(logs.find((l) => l.studentId === w.studentIds[0])).toMatchObject({ score: 8, feedback: "Comment 1" });
    expect(w.db.select().from(auditLog).all().map((a) => a.action)).toContain("publish.dry_run");
    // a dry run can be repeated; it never "uses up" a student
    expect((await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0)).dryRun).toBe(4);
  });

  it("a sandbox Moodle course receives the real writes, other courses never do", async () => {
    process.env.ROSGRADER_SAFE_MOODLE_COURSES = "37892";
    try {
      const w = world({ safe: true, sandbox: [37892] });
      expect(buildPublishPreview(w.db, w.admin, w.taskId, POINTS).mode).toBe("apply");
      const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
      expect(r).toMatchObject({ mode: "apply", sent: 4 });
    } finally {
      delete process.env.ROSGRADER_SAFE_MOODLE_COURSES;
    }
    const other = world({ safe: true });
    expect(buildPublishPreview(other.db, other.admin, other.taskId, POINTS).mode).toBe("dry_run");
  });

  it("the Moodle client itself refuses the write even if the dry-run branch were bypassed", async () => {
    const w = world({ safe: true });
    await expect(w.moodle.port.saveGrade({ courseMoodleId: 37892, assignId: 502, userId: 1001, grade: 8, feedback: "x", workflowState: "" })).rejects.toThrow(/Safe mode is on/);
    expect(w.moodle.fake.calls).toHaveLength(0);
  });
});

describe("test grades", () => {
  function live(w: World) {
    w.db.insert(appSettings).values({ key: MODE_KEY, value: "live", updatedAt: T0 }).onConflictDoUpdate({ target: appSettings.key, set: { value: "live" } }).run();
  }

  it("are excluded from publishing in live mode, whatever else is true", async () => {
    const w = world({ safe: true });
    // two grades were saved in safe mode, two are real
    w.db.update(grades).set({ isTest: true }).where(eq(grades.studentId, w.studentIds[0])).run();
    w.db.update(grades).set({ isTest: true }).where(eq(grades.studentId, w.studentIds[1])).run();
    live(w);
    const p = buildPublishPreview(w.db, w.admin, w.taskId, POINTS);
    expect(p.mode).toBe("apply");
    expect(p.rows.map((r) => [r.name, r.status])).toEqual([["Student 01", "test_grade"], ["Student 02", "test_grade"], ["Student 03", "ready"], ["Student 04", "ready"]]);
    const stack = moodleStack();
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: stack.port }, T0);
    expect(r).toMatchObject({ sent: 2, skipped: 2 });
    expect(stack.saves.map((s) => s.get("userid")).sort()).toEqual(["1003", "1004"]);
    // forcing the student ids doesn't help either
    const forced = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: stack.port, studentIds: [w.studentIds[0]] }, T0);
    expect(forced.sent).toBe(0);
    expect(stack.saves).toHaveLength(2);
  });
});

describe("fix round 1 — item 7: concurrent Apply sends each student once", () => {
  // claims are stamped with the wall clock, so these tests pin it to T0
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());
  it("a double submit produces exactly one save_grade per student", async () => {
    const w = world();
    // a slow Moodle, so the two runs overlap
    const slow = { ...w.moodle.port, saveGrade: async (c: Parameters<typeof w.moodle.port.saveGrade>[0]) => { await new Promise((r) => setTimeout(r, 15)); return w.moodle.port.saveGrade(c); } };
    const run = () => applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: slow }, T0);
    const [a, b] = await Promise.all([run(), run()]);
    expect(w.moodle.saves).toHaveLength(4);
    expect(new Set(w.moodle.saves.map((p) => p.get("userid"))).size).toBe(4);
    expect(a.sent + b.sent).toBe(4);
    expect(a.failed + b.failed).toBe(0);
    const logs = w.db.select().from(publishLog).all();
    expect(logs.filter((l) => l.status === "sent")).toHaveLength(4);
    expect(logs.filter((l) => l.status === "sending")).toHaveLength(0);
  });

  it("a crashed run's claim is ignored after five minutes, so the student is not stuck", async () => {
    const w = world();
    const stale = new Date(T0.getTime() - 6 * 60_000);
    w.db.insert(publishLog).values({ runId: "dead", taskId: w.taskId, studentId: w.studentIds[0], gradeId: null, actorId: w.admin.id, status: "sending", dryRun: false, score: 8, feedback: "", feedbackHash: "x", createdAt: stale }).run();
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(r.sent).toBe(4);
    // while the claim is fresh, the student is left to whoever holds it
    const w2 = world();
    w2.db.insert(publishLog).values({ runId: "live", taskId: w2.taskId, studentId: w2.studentIds[0], gradeId: null, actorId: w2.admin.id, status: "sending", dryRun: false, score: 8, feedback: "", feedbackHash: "x", createdAt: new Date(T0.getTime() - 60_000) }).run();
    const r2 = await applyPublish(w2.db, w2.admin, { taskId: w2.taskId, assignment: POINTS, port: w2.moodle.port }, T0);
    expect(r2.sent).toBe(3);
    expect(w2.moodle.saves.map((p) => p.get("userid"))).not.toContain("1001");
  });

  it("a failure is recorded on the claimed row and the retry claims it again", async () => {
    const w = world();
    w.moodle.failUsers.add(1001);
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(r).toMatchObject({ sent: 3, failed: 1 });
    expect(w.db.select().from(publishLog).all().filter((l) => l.status === "failed")).toHaveLength(1);
    w.moodle.failUsers.clear();
    expect((await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0)).sent).toBe(1);
  });
});

describe("S9 N6: a claim is stamped when it is made, not when the run started", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  it("a long run stamps each student's claim with the clock at that moment", async () => {
    const w = world();
    // every Moodle call takes ten minutes of wall clock
    const slow = { ...w.moodle.port, saveGrade: async (c: Parameters<typeof w.moodle.port.saveGrade>[0]) => { vi.setSystemTime(Date.now() + 10 * 60_000); return w.moodle.port.saveGrade(c); } };
    await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: slow }, T0);
    const stamps = w.db.select().from(publishLog).all().filter((l) => l.status === "sent").map((l) => l.createdAt.getTime());
    expect(stamps).toEqual([0, 10, 20, 30].map((m) => T0.getTime() + m * 60_000));
  });

  it("the five-minute freshness check uses the same clock, so a long run's own claims are not mistaken for dead ones", async () => {
    const w = world();
    w.db.insert(publishLog).values({ runId: "other", taskId: w.taskId, studentId: w.studentIds[3], gradeId: null, actorId: w.admin.id, status: "sending", dryRun: false, score: 9, feedback: "", feedbackHash: "x", createdAt: new Date(T0.getTime() + 8 * 60_000) }).run();
    const slow = { ...w.moodle.port, saveGrade: async (c: Parameters<typeof w.moodle.port.saveGrade>[0]) => { vi.setSystemTime(Date.now() + 5 * 60_000); return w.moodle.port.saveGrade(c); } };
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: slow }, T0);
    // by the time the 4th student comes up (T0+15 min) the other run's claim (T0+8) is 7 minutes old → dead; it is taken over
    expect(r.sent).toBe(4);
  });
});

describe("S9: only approved grades are publishable, and only by the reviewer", () => {
  const second = (w: World) => ({ id: makeUser(w.db, "admin", "Admin Second", "second@example.test", new Date(T0.getTime() + 86_400_000)).id, role: "admin" as const });
  const gradeOf = (w: World, i: number) => w.db.select().from(grades).where(eq(grades.studentId, w.studentIds[i])).get()!;
  const rowOf = (w: World, i: number, viewer: Actor = w.admin) => buildPublishPreview(w.db, viewer, w.taskId, POINTS).rows.find((r) => r.studentId === w.studentIds[i])!;

  it("a submitted grade is 'awaiting review', a returned one 'returned', an approved one 'ready'", () => {
    const w = world();
    w.db.update(grades).set({ reviewStatus: "submitted", approvedFinal: null, approvedCommentHash: null }).where(eq(grades.studentId, w.studentIds[0])).run();
    w.db.update(grades).set({ reviewStatus: "returned", reviewNote: "check", approvedFinal: null, approvedCommentHash: null }).where(eq(grades.studentId, w.studentIds[1])).run();
    expect(rowOf(w, 0)).toMatchObject({ status: "awaiting_review", detail: expect.stringContaining("reviewing admin") });
    expect(rowOf(w, 1)).toMatchObject({ status: "returned" });
    expect(rowOf(w, 2)).toMatchObject({ status: "ready" });
    expect(summarize(buildPublishPreview(w.db, w.admin, w.taskId, POINTS).rows)).toMatchObject({ ready: 2, awaiting_review: 1, returned: 1 });
  });

  it("only approved grades go out: Apply sends the approved ones and skips the rest", async () => {
    const w = world();
    w.db.update(grades).set({ reviewStatus: "submitted", approvedFinal: null }).where(eq(grades.studentId, w.studentIds[0])).run();
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(r).toMatchObject({ sent: 3, skipped: 1 });
    expect(w.moodle.saves.map((p) => p.get("userid")).sort()).toEqual(["1002", "1003", "1004"]);
    // forcing the student does not help
    const forced = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port, studentIds: [w.studentIds[0]] }, T0);
    expect(forced.sent).toBe(0);
  });

  it("an adjustment by another admin after approval makes the row 'changed after approval' — not ready, not sent", async () => {
    const w = world();
    const other = second(w);
    addAdjustment(w.db, other, w.taskId, w.studentIds[0], -1, "style", T0);
    expect(rowOf(w, 0)).toMatchObject({ status: "approval_changed", score: 7 });
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(r.sent).toBe(3);
    // the reviewer approves it again → ready with the new final score
    approveNow(w.db, w.admin, gradeOf(w, 0).id, T0);
    expect(rowOf(w, 0)).toMatchObject({ status: "ready", score: 7 });
  });

  it("an override, a re-score and a comment change flip it too", () => {
    const w = world();
    setOverride(w.db, w.admin, w.taskId, w.studentIds[0], 3, "appeal", T0);
    w.db.update(grades).set({ points: 2 }).where(eq(grades.studentId, w.studentIds[1])).run(); // what a re-score does in place
    w.db.update(grades).set({ commentStudent: "Edited later" }).where(eq(grades.studentId, w.studentIds[2])).run();
    expect([0, 1, 2, 3].map((i) => rowOf(w, i).status)).toEqual(["approval_changed", "approval_changed", "approval_changed", "ready"]);
  });

  it("a returned grade is not publishable; the preview names the reviewer and who may apply", () => {
    const w = world();
    const other = second(w);
    returnGrade(w.db, w.admin, gradeOf(w, 0).id, "look again", T0);
    expect(rowOf(w, 0).status).toBe("returned");
    expect(() => approveNow(w.db, w.admin, gradeOf(w, 0).id, T0)).toThrow(/returned/);
    const asReviewer = buildPublishPreview(w.db, w.admin, w.taskId, POINTS);
    expect(asReviewer).toMatchObject({ reviewer: { id: w.admin.id, name: "Admin" }, canApply: true });
    const asOther = buildPublishPreview(w.db, other, w.taskId, POINTS);
    expect(asOther).toMatchObject({ reviewer: { id: w.admin.id, name: "Admin" }, canApply: false });
  });

  it("applyPublish refuses everyone but the reviewer — Apply and Dry run, another admin and a grader", async () => {
    const w = world();
    const other = second(w);
    const grader = { id: makeUser(w.db, "grader", "G2", "g2@example.test").id, role: "grader" as const };
    for (const actor of [other, grader]) {
      await expect(applyPublish(w.db, actor, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0)).rejects.toThrow(AccessDeniedError);
    }
    expect(w.moodle.saves).toHaveLength(0);
    expect(w.db.select().from(publishLog).all()).toHaveLength(0);
    const dry = world({ safe: true });
    const dryOther = second(dry);
    await expect(applyPublish(dry.db, dryOther, { taskId: dry.taskId, assignment: POINTS, port: dry.moodle.port }, T0)).rejects.toThrow(AccessDeniedError);
    expect(dry.db.select().from(publishLog).all()).toHaveLength(0);
  });

  it("follows the setting: after the first admin picks Admin Second, Admin may no longer publish", async () => {
    const w = world();
    const other = second(w);
    setReviewer(w.db, w.admin, w.db.select().from(courses).get()!.id, other.id, new Date(T0.getTime() + 3 * 86_400_000));
    await expect(applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0)).rejects.toThrow(AccessDeniedError);
    expect(buildPublishPreview(w.db, w.admin, w.taskId, POINTS).canApply).toBe(false);
    expect(buildPublishPreview(w.db, other, w.taskId, POINTS)).toMatchObject({ canApply: true, reviewer: { id: other.id } });
  });

  it("safe mode: approved test grades go through the whole flow, and Publish is a dry run", async () => {
    const w = world({ safe: true });
    // approved by the reviewer: ready; one still waiting
    w.db.update(grades).set({ reviewStatus: "submitted", approvedFinal: null }).where(eq(grades.studentId, w.studentIds[3])).run();
    expect(rowOf(w, 3).status).toBe("awaiting_review");
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(r).toMatchObject({ mode: "dry_run", dryRun: 3 });
    expect(w.moodle.fake.calls).toHaveLength(0);
  });
});

describe("fix round 1, L4: the reviewer is re-checked for every student", () => {
  it("a reviewer change in the middle of a run stops the remaining students (Apply)", async () => {
    const w = world();
    const other = { id: makeUser(w.db, "admin", "Admin Second", "second@example.test", new Date(T0.getTime() + 86_400_000)).id, role: "admin" as const };
    const courseId = w.db.select().from(courses).get()!.id;
    let calls = 0;
    const port = {
      ...w.moodle.port,
      saveGrade: async (c: Parameters<typeof w.moodle.port.saveGrade>[0]) => {
        calls += 1;
        if (calls === 1) setReviewer(w.db, w.admin, courseId, other.id, new Date(T0.getTime() + 3 * 86_400_000)); // the first admin hands the review over mid-run
        return w.moodle.port.saveGrade(c);
      },
    };
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port }, T0);
    expect(r).toMatchObject({ sent: 1, failed: 0 });
    expect(r.stopped).toMatch(/no longer .*reviewing admin|Only Admin Second/);
    expect(w.moodle.saves).toHaveLength(1);
    expect(w.db.select().from(publishLog).all().map((l) => l.status)).toEqual(["sent"]);
    expect(w.db.select().from(auditLog).all().find((a) => a.action === "publish.apply")?.meta).toMatchObject({ sent: 1, stopped: expect.any(String) });
    // the new reviewer finishes the job
    const rest = await applyPublish(w.db, other, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(rest.sent).toBe(3);
  });

  it("the same in a Dry run: no further log rows once the reviewer changed", async () => {
    const w = world({ safe: true });
    const other = { id: makeUser(w.db, "admin", "Admin Second", "second@example.test", new Date(T0.getTime() + 86_400_000)).id, role: "admin" as const };
    const courseId = w.db.select().from(courses).get()!.id;
    // the "reviewer change" happens between students: the first admin's own dry-run loop sees it on the next iteration
    const real = w.db.insert.bind(w.db);
    let logRows = 0;
    (w.db as unknown as { insert: typeof w.db.insert }).insert = ((table: unknown) => {
      if (table === publishLog && ++logRows === 2) setReviewer(w.db, w.admin, courseId, other.id, new Date(T0.getTime() + 3 * 86_400_000));
      return real(table as never);
    }) as typeof w.db.insert;
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(r.dryRun).toBe(2);
    expect(r.stopped).toBeTruthy();
    expect(w.db.select().from(publishLog).all()).toHaveLength(2);
  });
});

describe("fix round 1, item 1: text that reaches Moodle cannot change after approval", () => {
  it("±2 adjustments with new reasons after a publish → 'changed after approval', nothing is re-sent", async () => {
    const w = world();
    const a = addAdjustment(w.db, w.admin, w.taskId, w.studentIds[0], 2, "bonus: extra feature", T0);
    const b = addAdjustment(w.db, w.admin, w.taskId, w.studentIds[0], -2, "penalty: style", T0);
    reapprove(w);
    const sent = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port, includeAdjustments: true }, T0);
    expect(sent.sent).toBe(4);
    removeAdjustment(w.db, w.admin, a.id, T0);
    removeAdjustment(w.db, w.admin, b.id, T0);
    addAdjustment(w.db, w.admin, w.taskId, w.studentIds[0], 2, "bonus: something else", T0);
    addAdjustment(w.db, w.admin, w.taskId, w.studentIds[0], -2, "penalty: suspected copying", T0);
    const row = buildPublishPreview(w.db, w.admin, w.taskId, POINTS, { includeAdjustments: true }).rows.find((r) => r.studentId === w.studentIds[0])!;
    expect(row).toMatchObject({ score: 8, status: "approval_changed" });
    const again = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port, includeAdjustments: true }, T0);
    expect(again.sent).toBe(0);
    expect(w.moodle.saves).toHaveLength(4);
  });

  it("an override with the same value and a new reason → not ready until the reviewer approves it again", () => {
    const w = world();
    setOverride(w.db, w.admin, w.taskId, w.studentIds[1], 5, "appeal decision", T0);
    reapprove(w);
    expect(buildPublishPreview(w.db, w.admin, w.taskId, POINTS).rows.find((r) => r.studentId === w.studentIds[1])?.status).toBe("ready");
    setOverride(w.db, w.admin, w.taskId, w.studentIds[1], 5, "a reason nobody approved", T0);
    expect(buildPublishPreview(w.db, w.admin, w.taskId, POINTS).rows.find((r) => r.studentId === w.studentIds[1])?.status).toBe("approval_changed");
  });
});


describe("S46: publish a selection, and only students who attended a TA meeting when the switch is on", () => {
  const meet = (w: World, studentId: number, attended: boolean, taskId: number | null = w.taskId, score: number | null = attended ? 7 : null) => {
    const courseId = w.db.select().from(tasks).where(eq(tasks.id, w.taskId)).get()!.courseId!;
    w.db.insert(meetings).values({ courseId, studentId, graderId: w.graderId, taskId, meetingDate: "2026-10-12", attended, score, createdAt: T0, updatedAt: T0, updatedBy: w.graderId }).run();
    return courseId;
  };

  it("sends only the selected students", async () => {
    const w = world();
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port, studentIds: [w.studentIds[1], w.studentIds[3]], moodleAccount: { userId: w.admin.id, via: "own" } }, T0);
    expect(r).toMatchObject({ sent: 2, skipped: 2 });
    expect(w.moodle.saves.map((p) => p.get("userid")).sort()).toEqual(["1002", "1004"]);
    const run = w.db.select().from(auditLog).where(eq(auditLog.action, "publish.apply")).get()!;
    expect(run.meta).toMatchObject({ sent: 2, selected: 2, requireMeeting: false, moodleAccountUserId: w.admin.id, via: "own" });
  });

  it("with the switch off every approved student is ready, and the meeting rides along for the red flag", () => {
    const w = world();
    meet(w, w.studentIds[0], true);
    const rows = buildPublishPreview(w.db, w.admin, w.taskId, POINTS).rows;
    expect(rows.every((r) => r.status === "ready")).toBe(true);
    expect(rows.find((r) => r.studentId === w.studentIds[0])?.meeting).toMatchObject({ attended: true, score: 7, taName: "Grader Alpha" });
    expect(rows.find((r) => r.studentId === w.studentIds[1])?.meeting).toBeNull();
  });

  it("with the switch on, a student without an attended meeting for the task is held, even when selected", async () => {
    const w = world();
    const courseId = meet(w, w.studentIds[0], true);
    meet(w, w.studentIds[1], false);
    meet(w, w.studentIds[2], true, null);
    setPublishRequiresMeeting(w.db, w.admin, courseId, true, T0);
    const p = buildPublishPreview(w.db, w.admin, w.taskId, POINTS);
    expect(p.requireMeeting).toBe(true);
    expect(p.rows.map((r) => r.status)).toEqual(["ready", "no_meeting", "no_meeting", "no_meeting"]);
    expect(p.rows[1].detail).toBe("Absent from the TA meeting on Mon 12 Oct (Grader Alpha)");
    expect(p.rows[2].detail).toBe("No TA meeting logged for this task");
    expect(summarize(p.rows)).toMatchObject({ ready: 1, no_meeting: 3 });
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port, studentIds: w.studentIds }, T0);
    expect(r).toMatchObject({ sent: 1, skipped: 3 });
    expect(w.moodle.saves.map((s) => s.get("userid"))).toEqual(["1001"]);
  });

  it("an already-published student stays published when the switch goes on; a later change is held", async () => {
    const w = world();
    const courseId = meet(w, w.studentIds[0], false);
    await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    setPublishRequiresMeeting(w.db, w.admin, courseId, true, T0);
    expect(buildPublishPreview(w.db, w.admin, w.taskId, POINTS).rows[0].status).toBe("published");
    addAdjustment(w.db, w.admin, w.taskId, w.studentIds[0], -1, "late report", T0);
    reapprove(w);
    expect(buildPublishPreview(w.db, w.admin, w.taskId, POINTS).rows[0].status).toBe("no_meeting");
  });

  it("only the reviewing admin switches it; the switch is audited once per change", () => {
    const w = world();
    const courseId = meet(w, w.studentIds[0], true);
    const other = makeUser(w.db, "admin", "Admin Second", "a2@example.test");
    expect(() => setPublishRequiresMeeting(w.db, { id: other.id, role: "admin" }, courseId, true, T0)).toThrow(AccessDeniedError);
    setPublishRequiresMeeting(w.db, w.admin, courseId, true, T0);
    setPublishRequiresMeeting(w.db, w.admin, courseId, true, T0);
    expect(w.db.select().from(courses).where(eq(courses.id, courseId)).get()?.publishRequiresMeeting).toBe(true);
    expect(w.db.select().from(auditLog).where(eq(auditLog.action, "course.publish_requires_meeting")).all()).toHaveLength(1);
  });

  it("with a minimum TA rating, an attended student rated below it (or not rated) is held too; only with the switch on", async () => {
    const w = world();
    const courseId = meet(w, w.studentIds[0], true, w.taskId, 8);
    meet(w, w.studentIds[1], true, w.taskId, 4);
    meet(w, w.studentIds[2], true, w.taskId, null);
    meet(w, w.studentIds[3], true, w.taskId, 6);
    setPublishMinMeetingScore(w.db, w.admin, courseId, 6, T0);
    // the minimum only applies while "Only students who attended" is on
    expect(buildPublishPreview(w.db, w.admin, w.taskId, POINTS).rows.every((r) => r.status === "ready")).toBe(true);
    setPublishRequiresMeeting(w.db, w.admin, courseId, true, T0);
    const p = buildPublishPreview(w.db, w.admin, w.taskId, POINTS);
    expect(p.minMeetingScore).toBe(6);
    expect(p.rows.map((r) => r.status)).toEqual(["ready", "low_meeting_score", "low_meeting_score", "ready"]);
    expect(p.rows[1].detail).toBe("TA rating 4/10 is below the minimum of 6/10");
    expect(p.rows[2].detail).toBe("TA meeting not rated; the minimum is 6/10");
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port, studentIds: w.studentIds }, T0);
    expect(r).toMatchObject({ sent: 2, skipped: 2 });
    setPublishMinMeetingScore(w.db, w.admin, courseId, null, T0);
    expect(buildPublishPreview(w.db, w.admin, w.taskId, POINTS).rows.filter((x) => x.status === "ready")).toHaveLength(2);
    expect(w.db.select().from(auditLog).where(eq(auditLog.action, "course.publish_min_meeting_score")).all()).toHaveLength(2);
  });

  it("the minimum is a whole number from 0 to 10, set by the reviewing admin only", () => {
    const w = world();
    const courseId = meet(w, w.studentIds[0], true);
    expect(() => setPublishMinMeetingScore(w.db, w.admin, courseId, 11, T0)).toThrow(/0 to 10/);
    expect(() => setPublishMinMeetingScore(w.db, w.admin, courseId, 5.5, T0)).toThrow(/whole number/);
    const other = makeUser(w.db, "admin", "Admin Second", "a2@example.test");
    expect(() => setPublishMinMeetingScore(w.db, { id: other.id, role: "admin" }, courseId, 5, T0)).toThrow(AccessDeniedError);
  });

  it("stops when Moodle refuses the account itself, leaving the rest unclaimed for another account", async () => {
    const w = world();
    w.moodle.refuseUsers.add(1003);
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(r).toMatchObject({ sent: 2, failed: 0, accountRefused: { kind: "auth", message: expect.stringContaining("token") } });
    // nothing logged as failed or left "sending" for the refused student: the next account's run sends them
    expect(w.db.select().from(publishLog).all().map((l) => l.status)).toEqual(["sent", "sent"]);
    w.moodle.refuseUsers.clear();
    const next = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port }, T0);
    expect(next).toMatchObject({ sent: 2, skipped: 2 });
  });

  it("does not send a selected student whose score changed since the reviewer's page showed it", async () => {
    const w = world();
    const r = await applyPublish(w.db, w.admin, { taskId: w.taskId, assignment: POINTS, port: w.moodle.port, studentIds: [w.studentIds[0], w.studentIds[1]], expectedScores: new Map([[w.studentIds[0], 8], [w.studentIds[1], 9]]) }, T0);
    expect(r).toMatchObject({ sent: 1, stale: 1 });
    expect(w.moodle.saves.map((p) => p.get("userid"))).toEqual(["1001"]);
  });
});
