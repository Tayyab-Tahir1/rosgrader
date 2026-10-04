import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { taskSlugFromTitle } from "@/lib/moodle/task-slug";
import {
  allocations,
  analysisRuns,
  type Course,
  courses,
  courseStudents,
  gradeDrafts,
  grades,
  type Role,
  type Student,
  students,
  type Submission,
  submissions,
  type Task,
  tasks,
  type User,
  users,
} from "@/lib/db/schema";

/**
 * Builders for SYNTHETIC grading data (unit tests, e2e seeding, screenshots). Never real people: names are
 * "Student NN" / "Grader X", emails end in example.test, codes are 9xxxxx.
 */
type W = Pick<Db, "select" | "insert" | "update">;

/**
 * The default "now" of every builder below: a fixed instant earlier than any date the suites derive from their own
 * constants, so test data never depends on the real clock (rows created "now" sort before rows created "later").
 */
export const TEST_EPOCH = new Date("2026-09-01T08:00:00Z");

export function makeUser(db: W, role: Role, name: string, email: string, now = TEST_EPOCH): User {
  const existing = db.select().from(users).where(eq(users.email, email)).get();
  if (existing) return existing;
  return db
    .insert(users)
    .values({
      role,
      active: true,
      username: email.split("@")[0],
      email,
      emailVouched: true,
      fullName: name,
      createdAt: now,
      adminSince: role === "admin" ? now : null,
    })
    .returning()
    .get();
}

export function makeCourse(db: W, moodleCourseId: number, name = "IAS0220_EN_2026_sügis", term = "2026 Autumn", now = TEST_EPOCH): Course {
  return db.insert(courses).values({ moodleCourseId, name, term, status: "active", createdAt: now, lastSyncedAt: now }).returning().get();
}

export function makeTask(db: W, courseId: number, title: string, sortOrder: number, dueAt: Date | null, now = TEST_EPOCH): Task {
  const slug = taskSlugFromTitle(title).slug;
  return db
    .insert(tasks)
    .values({ courseId, slug, title, sortOrder, dueAt, syncedAt: now, createdAt: now, moodleCmid: 9000 + sortOrder + courseId * 100 })
    .returning()
    .get();
}

/** `count` students "Student NN" enrolled in the course; moodle ids / codes offset by `base` to stay unique. */
export function makeStudents(db: W, courseId: number, count: number, base: number, now = TEST_EPOCH): Student[] {
  const out: Student[] = [];
  for (let i = 1; i <= count; i++) {
    const n = String(i).padStart(2, "0");
    const s = db
      .insert(students)
      .values({
        moodleUserId: base + i,
        fullName: `Student ${n}`,
        firstName: "Student",
        lastName: n,
        email: `student.${base + i}@students.example.test`,
        code: String(900000 + base + i),
        codeSource: "moodle",
        createdAt: now,
      })
      .returning()
      .get();
    db.insert(courseStudents).values({ courseId, studentId: s.id, enrolledAt: now }).run();
    out.push(s);
  }
  return out;
}

export function makeSubmission(
  db: W,
  taskId: number,
  studentId: number,
  opts: { status?: Submission["status"]; at?: Date; late?: boolean; extensionUntil?: Date | null; version?: string } = {},
): Submission {
  const at = opts.at ?? TEST_EPOCH;
  const version = opts.version ?? `v${taskId}-${studentId}`;
  return db
    .insert(submissions)
    .values({
      taskId,
      studentId,
      status: opts.status ?? "submitted",
      timemodified: at,
      late: opts.late ?? false,
      extensionUntil: opts.extensionUntil ?? null,
      versionHash: version,
      files: [{ name: `ias0220_${studentId}.zip`, size: 2048, mime: "application/zip", timemodified: Math.floor(at.getTime() / 1000) }],
      syncedAt: at,
    })
    .returning()
    .get();
}

export function makeAllocation(db: W, taskId: number, studentId: number, graderId: number, at = TEST_EPOCH, assignedBy: number | null = null) {
  return db.insert(allocations).values({ taskId, studentId, graderId, assignedAt: at, assignedBy }).returning().get();
}

export function makeGrade(
  db: W,
  taskId: number,
  studentId: number,
  graderId: number,
  points: number,
  opts: { at?: Date; commentStudent?: string } = {},
) {
  const at = opts.at ?? TEST_EPOCH;
  return db
    .insert(grades)
    .values({
      taskId,
      studentId,
      graderId,
      answers: {},
      points,
      commentStudent: opts.commentStudent ?? "Good work overall.\nSee the notes on the timer period.",
      createdAt: at,
      updatedAt: at,
    })
    .returning()
    .get();
}

export function makeDraft(db: W, taskId: number, studentId: number, graderId: number, at = TEST_EPOCH) {
  return db.insert(gradeDrafts).values({ taskId, studentId, graderId, answers: {}, updatedAt: at }).returning().get();
}

/** A finished analysis run with a minimal report (rubric rows + optional similarity peers). */
export function makeAnalysis(
  db: W,
  submission: Pick<Submission, "id" | "versionHash">,
  rows: { pass: number; fail: number; needsHuman: number },
  similarity: { studentId: number; score: number; files?: string[] }[] = [],
  at = TEST_EPOCH,
) {
  const rubric: Record<string, unknown>[] = [];
  const checks: Record<string, unknown>[] = [];
  let i = 0;
  const push = (basis: "auto" | "needs_human", status: "pass" | "fail") => {
    i += 1;
    checks.push({ id: `c${i}`, title: `Check ${i}`, status, summary: "", evidence: [] });
    rubric.push({
      item_title: "Criterion 1",
      row: `Row ${i}`,
      row_key: `Criterion 1 [Row ${i}]`,
      row_key_norm: `Criterion 1 [Row ${i}]`,
      answer: status === "pass" ? "Yes" : "No",
      confidence: basis === "auto" ? 0.9 : 0.4,
      basis,
      check_ids: [`c${i}`],
      explanation: "",
    });
  };
  for (let k = 0; k < rows.pass; k++) push("auto", "pass");
  for (let k = 0; k < rows.fail; k++) push("auto", "fail");
  for (let k = 0; k < rows.needsHuman; k++) push("needs_human", "pass");
  const report = {
    schema_version: "1",
    status: "ok",
    task_id: "task-2",
    checks,
    rubric,
    similarity: similarity.map((s) => ({ peer_id: `student-${s.studentId}`, score: s.score, shared_files: s.files ?? ["random_walker.py"] })),
  };
  return db
    .insert(analysisRuns)
    .values({ submissionId: submission.id, versionHash: submission.versionHash ?? "", status: "done", report, startedAt: at, finishedAt: at })
    .returning()
    .get();
}
