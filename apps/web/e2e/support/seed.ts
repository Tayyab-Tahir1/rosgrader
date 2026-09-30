import path from "node:path";
import { openDb } from "@/lib/db/db";
import { and, eq } from "drizzle-orm";
import { dropStudent } from "@/lib/allocation/drops";
import { type DemoCourse, seedDemoCourse } from "@/lib/allocation/testing/demo-course";
import { allocations, grades } from "@/lib/db/schema";
import { addAdjustment, recomputeLatePenalties, setOverride } from "@/lib/grades/adjustments";
import { updateTaskSettings } from "@/lib/grades/settings";

let counter = 0;

/**
 * Write a fresh SYNTHETIC demo course into the e2e server's database (same SQLite file, WAL mode). Each call
 * creates a new course with unique Moodle ids, so specs don't depend on each other's data.
 */
export function seedCourse(opts: { name?: string; term?: string; base?: number } = {}): DemoCourse {
  const dir = process.env.E2E_DATA_DIR;
  if (!dir) throw new Error("E2E_DATA_DIR is not set (run through playwright.config.ts)");
  const db = openDb(path.join(dir, "rosgrader.sqlite"));
  counter += 1;
  const stamp = (Date.now() % 1_000_000) * 10 + counter;
  return seedDemoCourse(db, { moodleCourseId: 50_000_000 + stamp, ...opts, base: opts.base ?? stamp * 100 });
}

/**
 * The demo course plus the states the screenshots show: a dropped student in the pool, a bonus, an override and
 * the automatic late penalty on Task 1. Codes stay 6-digit (base 100) — call once per e2e database.
 */
export function seedScreensCourse(): DemoCourse {
  const demo = seedCourse({ base: 100 });
  const db = openDb(path.join(process.env.E2E_DATA_DIR!, "rosgrader.sqlite"));
  const admin = { id: demo.admin.id, role: "admin" as const };
  const bravo = demo.graders[1];
  const theirs = db.select().from(allocations).where(and(eq(allocations.taskId, demo.tasks.t2.id), eq(allocations.graderId, bravo.id))).all();
  const open = theirs.find((a) => !db.select().from(grades).where(and(eq(grades.taskId, a.taskId), eq(grades.studentId, a.studentId))).get());
  if (open) dropStudent(db, { id: bravo.id, role: "grader" }, demo.tasks.t2.id, open.studentId, "graded this student before");
  addAdjustment(db, admin, demo.tasks.t1.id, demo.students[1].id, 1.5, "bonus: extra feature");
  setOverride(db, admin, demo.tasks.t1.id, demo.students[4].id, 7, "appeal decision");
  updateTaskSettings(db, admin, demo.tasks.t1.id, { latePenalty: { enabled: true, pointsPerDay: 1, cap: 3, graceMinutes: 15 } });
  recomputeLatePenalties(db, admin, demo.tasks.t1.id);
  return demo;
}
