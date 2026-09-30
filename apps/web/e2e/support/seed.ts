import path from "node:path";
import { openDb } from "@/lib/db/db";
import { type DemoCourse, seedDemoCourse } from "@/lib/allocation/testing/demo-course";

let counter = 0;

/**
 * Write a fresh SYNTHETIC demo course into the e2e server's database (same SQLite file, WAL mode). Each call
 * creates a new course with unique Moodle ids, so specs don't depend on each other's data.
 */
export function seedCourse(opts: { name?: string; term?: string } = {}): DemoCourse {
  const dir = process.env.E2E_DATA_DIR;
  if (!dir) throw new Error("E2E_DATA_DIR is not set (run through playwright.config.ts)");
  const db = openDb(path.join(dir, "rosgrader.sqlite"));
  counter += 1;
  const stamp = (Date.now() % 1_000_000) * 10 + counter;
  return seedDemoCourse(db, { moodleCourseId: 50_000_000 + stamp, base: stamp * 100, ...opts });
}
