import path from "node:path";
import { and, eq, inArray, isNotNull, isNull, like, lte, max, or, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { appSettings, courses, grades, submissions, tasks } from "@/lib/db/schema";
import { safeMoodleCourses } from "@/lib/safety/config";
import { getSafetyMode } from "@/lib/safety/mode";
import { removeUnder } from "./disk";
import { withCleanupLock } from "./lock";
import { markPurged } from "./rules";
import type { RetentionSettings } from "./settings";

const DAY_MS = 24 * 60 * 60 * 1000;
const KEPT_PREFIX = "retention.kept.course:";

export interface CourseToReview {
  id: number;
  name: string;
  status: "active" | "archived";
  endedAt: Date;
  /** Moodle's end date, or (without one) the last task deadline. */
  endSource: "moodle" | "deadline";
  /** Submissions without a really published, real grade of their version: "Delete files" removes those too. */
  unpublished: number;
}

/** Submissions of the course not covered by a current, real, really published grade of their version. */
export function unpublishedSubmissions(db: Pick<Db, "select">, courseId: number): number {
  const row = db
    .select({ n: sql<number>`count(*)` })
    .from(submissions)
    .innerJoin(tasks, eq(tasks.id, submissions.taskId))
    .leftJoin(
      grades,
      and(
        eq(grades.taskId, submissions.taskId),
        eq(grades.studentId, submissions.studentId),
        eq(grades.isCurrent, true),
        eq(grades.isTest, false),
        isNull(grades.discardedAt),
        isNotNull(grades.publishedAt),
        // a resubmission newer than the publish is not covered by it
        or(isNull(submissions.timemodified), lte(submissions.timemodified, grades.publishedAt)),
      ),
    )
    .where(and(eq(tasks.courseId, courseId), isNull(grades.id)))
    .get();
  return row?.n ?? 0;
}

/**
 * Courses whose data an admin should decide on: ended `reminderAfterEndDays` ago (Moodle's end date, else the last
 * task deadline) and not "kept" within that same period. In-app only (Admin → Storage and its nav badge).
 */
export function coursesToReview(db: Pick<Db, "select">, settings: RetentionSettings, now: Date): CourseToReview[] {
  const cutoff = now.getTime() - settings.reminderAfterEndDays * DAY_MS;
  const lastDue = new Map(
    db
      .select({ courseId: tasks.courseId, due: max(tasks.dueAt) })
      .from(tasks)
      .groupBy(tasks.courseId)
      .all()
      .map((r) => [r.courseId, r.due]),
  );
  const kept = new Map(
    db
      .select()
      .from(appSettings)
      .where(like(appSettings.key, `${KEPT_PREFIX}%`))
      .all()
      .map((r) => [Number(r.key.slice(KEPT_PREFIX.length)), new Date(r.value).getTime()]),
  );
  const out: CourseToReview[] = [];
  for (const c of db.select().from(courses).all()) {
    const endedAt = c.endsAt ?? lastDue.get(c.id) ?? null;
    if (!endedAt || endedAt.getTime() > cutoff) continue;
    const keptAt = kept.get(c.id);
    if (keptAt !== undefined && keptAt > cutoff) continue;
    out.push({ id: c.id, name: c.name, status: c.status, endedAt, endSource: c.endsAt ? "moodle" : "deadline", unpublished: unpublishedSubmissions(db, c.id) });
  }
  return out;
}

/**
 * Whether "Delete files" may run for a course: in safe mode only an allowlisted sandbox course
 * (ROSGRADER_SAFE_MOODLE_COURSES), like the automatic cleanup. The reason is shown next to the disabled button.
 */
export function courseDeletable(db: Pick<Db, "select">, courseId: number, env: NodeJS.ProcessEnv = process.env): { ok: true } | { ok: false; reason: string } {
  if (getSafetyMode(db, env).mode !== "safe") return { ok: true };
  const course = courseOf(db, courseId);
  if (safeMoodleCourses(env).has(course.moodleCourseId)) return { ok: true };
  return { ok: false, reason: "Safe mode is on: only an allowlisted sandbox course's files can be deleted." };
}

function courseOf(db: Pick<Db, "select">, courseId: number) {
  const course = db.select().from(courses).where(eq(courses.id, courseId)).get();
  if (!course) throw new DomainError("course_not_found", "Course not found");
  return course;
}

/** "Keep" a course's data: the reminder comes back after another reminder period. Admin only, audited. */
export function keepCourseData(db: Db, actor: Actor, courseId: number, now: Date = new Date()): void {
  db.transaction((tx) => {
    assertAdmin(tx, actor);
    courseOf(tx, courseId);
    const key = `${KEPT_PREFIX}${courseId}`;
    const value = now.toISOString();
    tx.insert(appSettings)
      .values({ key, value, updatedBy: actor.id, updatedAt: now })
      .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedBy: actor.id, updatedAt: now } })
      .run();
    audit(tx, { actorId: actor.id, action: "retention.course_keep", target: `course:${courseId}` }, now);
  });
}

/**
 * Delete every downloaded file of one course (all its tasks' submission caches and peer links), whatever the grades
 * say — the explicit admin action behind the reminder, confirmed by typing the course name. Grades, rubrics and the
 * audit log stay. An archived course's files cannot be downloaded again. Admin only, audited with the bytes freed.
 */
export async function purgeCourseFiles(
  db: Db,
  actor: Actor,
  courseId: number,
  typedName: string,
  dataDir: string,
  now: Date = new Date(),
): Promise<{ bytes: number; submissions: number }> {
  assertAdmin(db, actor);
  const course = courseOf(db, courseId);
  const allowed = courseDeletable(db, courseId);
  if (!allowed.ok) throw new DomainError("safe_mode", allowed.reason);
  if (typedName.trim() !== course.name) throw new DomainError("confirmation_mismatch", "Type the course name exactly to confirm.");
  const taskIds = db.select({ id: tasks.id }).from(tasks).where(eq(tasks.courseId, courseId)).all().map((t) => t.id);
  // never alongside the nightly cleanup or while the CLI updates, backs up or exports (it copies DATA_DIR)
  const outcome = await withCleanupLock(path.dirname(path.resolve(dataDir)), process.pid, async () => {
    let freed = 0;
    for (const taskId of taskIds) {
      freed += await removeUnder(dataDir, path.join(dataDir, "submissions", String(taskId)));
      freed += await removeUnder(dataDir, path.join(dataDir, "peers", String(taskId)));
    }
    return freed;
  });
  if (!outcome.ok) throw new DomainError("cleanup_busy", "A cleanup or a server update is running. Try again in a minute; nothing was deleted.");
  const bytes = outcome.value;
  const ids =
    taskIds.length === 0
      ? []
      : db
          .select({ id: submissions.id })
          .from(submissions)
          .where(and(inArray(submissions.taskId, taskIds)))
          .all()
          .map((s) => s.id);
  markPurged(db, ids, now);
  audit(db, { actorId: actor.id, action: "retention.course_purge", target: `course:${courseId}`, meta: { bytes, submissions: ids.length } }, now);
  return { bytes, submissions: ids.length };
}
