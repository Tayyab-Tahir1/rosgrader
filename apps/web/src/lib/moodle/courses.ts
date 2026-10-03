import { eq } from "drizzle-orm";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import { type Course, courses } from "@/lib/db/schema";
import { assertCourseWritable } from "./course-guard";
import type { MoodleClient } from "./client";
import { fetchCourseSnapshot } from "./snapshot";
import { applySnapshot, type SyncResult } from "./sync";

export interface CourseDeps {
  db: Db;
  moodle: MoodleClient;
  now?: () => Date;
  /** Test seam: runs between the Moodle fetch and the write transaction (where races can happen). */
  afterFetch?: () => void | Promise<void>;
}

export interface MoodleCourseOption {
  moodleCourseId: number;
  name: string;
  term: string | null;
  /** Local course row when the course was already added. */
  localCourseId: number | null;
  localStatus: Course["status"] | null;
}

const SEASONS: [RegExp, string][] = [
  [/s[üu]gis|autumn|fall/i, "Autumn"],
  [/kevad|spring/i, "Spring"],
  [/suvi|summer/i, "Summer"],
  [/talv|winter/i, "Winter"],
];

/** "IAS0220_EN_2026_sügis" → "2026 Autumn"; null when neither a year nor a season is recognisable. */
export function deriveTerm(courseName: string): string | null {
  const year = /(?<!\d)(20\d{2})(?!\d)/.exec(courseName)?.[1];
  const season = SEASONS.find(([re]) => re.test(courseName))?.[1];
  if (year && season) return `${year} ${season}`;
  return year ?? season ?? null;
}

/** The Moodle courses the token's owner is enrolled in, marked with whether they were already added. Admin only. */
export async function listMyMoodleCourses(deps: CourseDeps, actor: Actor, token: string): Promise<MoodleCourseOption[]> {
  assertAdmin(deps.db, actor);
  const info = await deps.moodle.getSiteInfo(token);
  const remote = await deps.moodle.getUserCourses(info.userid, token);
  const local = new Map(deps.db.select().from(courses).all().map((c) => [c.moodleCourseId, c]));
  return remote.map((c) => ({
    moodleCourseId: c.id,
    name: c.fullname,
    term: deriveTerm(c.fullname),
    localCourseId: local.get(c.id)?.id ?? null,
    localStatus: local.get(c.id)?.status ?? null,
  }));
}

/**
 * Create or refresh a course from Moodle: course row, assignments as tasks (existing form / sheet / spec mappings
 * survive), roster and submissions. Idempotent; refuses archived courses. Admin only.
 */
export async function addOrUpdateCourseFromMoodle(
  deps: CourseDeps,
  actor: Actor,
  moodleCourseId: number,
  token: string,
): Promise<{ course: Course; created: boolean; sync: SyncResult }> {
  assertAdmin(deps.db, actor);
  const preCheck = deps.db.select().from(courses).where(eq(courses.moodleCourseId, moodleCourseId)).get();
  if (preCheck?.status === "archived") {
    throw new DomainError("course_archived", `Course "${preCheck.name}" is archived and read-only`);
  }
  const fetchedAt = (deps.now ?? (() => new Date()))();
  const info = await deps.moodle.getSiteInfo(token);
  const [remote, snap] = await Promise.all([
    deps.moodle.getUserCourses(info.userid, token),
    fetchCourseSnapshot(deps.moodle, moodleCourseId, token, fetchedAt),
  ]);
  const summary = remote.find((c) => c.id === moodleCourseId);
  const name = summary?.fullname ?? snap.courseName ?? `Moodle course ${moodleCourseId}`;
  // Moodle sends 0 for "no end date"; retention reminds admins a year after the end (S13)
  const endsAt = summary?.enddate ? new Date(summary.enddate * 1000) : null;
  await deps.afterFetch?.();

  return deps.db.transaction((tx) => {
    // Re-read inside the transaction: the course may have been archived or created since the pre-check.
    const existing = tx.select().from(courses).where(eq(courses.moodleCourseId, moodleCourseId)).get();
    if (existing) assertCourseWritable(tx, existing.id);
    let course: Course;
    if (existing) {
      course = tx
        .update(courses)
        .set({ name, term: existing.term ?? deriveTerm(name), endsAt })
        .where(eq(courses.id, existing.id))
        .returning()
        .get();
    } else {
      course = tx
        .insert(courses)
        .values({ moodleCourseId, name, term: deriveTerm(name), status: "active", createdBy: actor.id, createdAt: fetchedAt, endsAt })
        .returning()
        .get();
    }
    const sync = applySnapshot(tx, course, snap);
    audit(
      tx,
      {
        actorId: actor.id,
        action: existing ? "course.update" : "course.add",
        target: `course:${course.id}`,
        meta: { moodleCourseId, tasks: sync.tasks, students: sync.students, submissions: sync.submissions, skipped: sync.skipped ?? null },
      },
      fetchedAt,
    );
    return { course: { ...course, lastSyncedAt: sync.skipped ? course.lastSyncedAt : fetchedAt }, created: !existing, sync };
  });
}

function setStatus(db: Db, actor: Actor, courseId: number, status: Course["status"], now: Date): Course {
  assertAdmin(db, actor);
  const course = db.select().from(courses).where(eq(courses.id, courseId)).get();
  if (!course) throw new DomainError("course_not_found", "Course not found");
  if (course.status === status) return course;
  const archivedAt = status === "archived" ? now : null;
  const updated = db.update(courses).set({ status, archivedAt }).where(eq(courses.id, courseId)).returning().get();
  audit(db, { actorId: actor.id, action: `course.${status === "archived" ? "archive" : "unarchive"}`, target: `course:${courseId}` }, now);
  return updated;
}

/** After archiving, every mutating course function (sync, import, grading writes) refuses. Admin only. */
export function archiveCourse(db: Db, actor: Actor, courseId: number, now: Date = new Date()): Course {
  return setStatus(db, actor, courseId, "archived", now);
}

export function unarchiveCourse(db: Db, actor: Actor, courseId: number, now: Date = new Date()): Course {
  return setStatus(db, actor, courseId, "active", now);
}
