import { and, eq, inArray, isNotNull, lt, notInArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { analysisRuns, courses, grades, mailOutbox, students, submissions, tasks } from "@/lib/db/schema";
import { safeMoodleCourses } from "@/lib/safety/config";
import { getSafetyMode } from "@/lib/safety/mode";
import type { RetentionSettings } from "./settings";

const DAY_MS = 24 * 60 * 60 * 1000;
const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);

export interface PurgeCandidate {
  submissionId: number;
  taskId: number;
  studentId: number;
  moodleUserId: number;
  reason: "published" | "archived";
}

/**
 * Submissions whose cached files may go. Only a student whose CURRENT grade for that task is real (not a test grade,
 * not discarded) and really published (`publishedAt`; a dry run never sets it) qualifies, and only while that grade
 * belongs to the version on disk: a submission changed in Moodle after the grade was saved or published, or a grade
 * whose analysis ran on another version, keeps its files. Then:
 * - an active course: `purgeAfterPublishDays` after publishing;
 * - an archived course: `archivedCourseDays` after archiving, whenever it was published (archived files cannot be
 *   downloaded again, so the archive date alone decides);
 * - safe mode: only an allowlisted sandbox course (ROSGRADER_SAFE_MOODLE_COURSES), whatever was published.
 */
export function purgeCandidates(db: Pick<Db, "select">, settings: RetentionSettings, now: Date, env: NodeJS.ProcessEnv = process.env): PurgeCandidate[] {
  const publishedBefore = daysBefore(now, settings.purgeAfterPublishDays);
  const archivedBefore = daysBefore(now, settings.archivedCourseDays);
  const sandboxOnly = getSafetyMode(db, env).mode === "safe" ? safeMoodleCourses(env) : null;
  const rows = db
    .select({
      submissionId: submissions.id,
      taskId: submissions.taskId,
      studentId: submissions.studentId,
      moodleUserId: students.moodleUserId,
      timemodified: submissions.timemodified,
      versionHash: submissions.versionHash,
      publishedAt: grades.publishedAt,
      gradeUpdatedAt: grades.updatedAt,
      gradedVersion: analysisRuns.versionHash,
      moodleCourseId: courses.moodleCourseId,
      courseStatus: courses.status,
      archivedAt: courses.archivedAt,
    })
    .from(submissions)
    .innerJoin(students, eq(students.id, submissions.studentId))
    .innerJoin(tasks, eq(tasks.id, submissions.taskId))
    .innerJoin(courses, eq(courses.id, tasks.courseId))
    .innerJoin(
      grades,
      and(
        eq(grades.taskId, submissions.taskId),
        eq(grades.studentId, submissions.studentId),
        eq(grades.isCurrent, true),
        eq(grades.isTest, false),
        sql`${grades.discardedAt} is null`,
        isNotNull(grades.publishedAt),
      ),
    )
    .leftJoin(analysisRuns, eq(analysisRuns.id, grades.analysisRunId))
    .all();
  const out: PurgeCandidate[] = [];
  for (const r of rows) {
    if (r.moodleUserId === null || !r.publishedAt) continue;
    if (sandboxOnly && !sandboxOnly.has(r.moodleCourseId)) continue;
    if (r.timemodified && (r.timemodified > r.publishedAt || r.timemodified > r.gradeUpdatedAt)) continue;
    if (r.gradedVersion && r.versionHash && r.gradedVersion !== r.versionHash) continue;
    const base = { submissionId: r.submissionId, taskId: r.taskId, studentId: r.studentId, moodleUserId: r.moodleUserId };
    if (r.courseStatus === "archived") {
      if (r.archivedAt && r.archivedAt <= archivedBefore) out.push({ ...base, reason: "archived" });
    } else if (r.publishedAt <= publishedBefore) {
      out.push({ ...base, reason: "published" });
    }
  }
  return out;
}

/**
 * Old analysis runs: everything except the runs a grade references and the newest run per submission version, and
 * never a run that is still queued or running. Returns the number of rows deleted and the report bytes freed.
 */
export function pruneReports(db: Db): { rows: number; bytes: number } {
  return db.transaction((tx) => {
    const referenced = tx.select({ id: grades.analysisRunId }).from(grades).where(isNotNull(grades.analysisRunId));
    const latest = tx
      .select({ id: sql<number>`max(${analysisRuns.id})` })
      .from(analysisRuns)
      .groupBy(analysisRuns.submissionId, analysisRuns.versionHash);
    const doomed = and(inArray(analysisRuns.status, ["done", "failed"]), notInArray(analysisRuns.id, referenced), notInArray(analysisRuns.id, latest));
    const size = tx
      .select({ n: sql<number>`count(*)`, bytes: sql<number>`coalesce(sum(length(cast(${analysisRuns.report} as blob))), 0)` })
      .from(analysisRuns)
      .where(doomed)
      .get();
    if (!size?.n) return { rows: 0, bytes: 0 };
    tx.delete(analysisRuns).where(doomed).run();
    return { rows: size.n, bytes: size.bytes };
  });
}

/** Sent, suppressed and failed mails older than `outboxDays` (by creation). Queued and sending rows are never touched. */
export function pruneOutbox(db: Db, settings: RetentionSettings, now: Date): number {
  const doomed = and(inArray(mailOutbox.status, ["sent", "suppressed", "failed"]), lt(mailOutbox.createdAt, daysBefore(now, settings.outboxDays)));
  return db.delete(mailOutbox).where(doomed).returning({ id: mailOutbox.id }).all().length;
}

/** Mark the purged submissions (the row and its grades stay; opening the student downloads the files again). */
export function markPurged(db: Pick<Db, "update">, submissionIds: number[], now: Date): void {
  if (submissionIds.length > 0) db.update(submissions).set({ filesPurgedAt: now }).where(inArray(submissions.id, submissionIds)).run();
}
