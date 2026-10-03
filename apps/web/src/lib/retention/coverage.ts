import { and, eq, isNotNull, type SQL, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { analysisRuns, courses, grades, students, submissions, tasks } from "@/lib/db/schema";

/** A submission with its current, real, really published grade (if any) and the version that grade's analysis ran on. */
export interface CoverageRow {
  submissionId: number;
  taskId: number;
  studentId: number;
  moodleUserId: number | null;
  timemodified: Date | null;
  versionHash: string | null;
  publishedAt: Date | null;
  gradeUpdatedAt: Date | null;
  gradedVersion: string | null;
  moodleCourseId: number;
  courseStatus: "active" | "archived";
  archivedAt: Date | null;
}

/**
 * The one rule for "the files on disk are covered by a publish": a current grade that is not a test grade, not
 * discarded and really published (`publishedAt`; a dry run never sets it), for the version on disk. A submission
 * changed in Moodle after the grade was saved or published, or a grade whose analysis ran on another version, is not
 * covered. The cleanup purges only covered files; "Delete files" warns about every submission that is not covered.
 */
export function isCovered(r: CoverageRow): r is CoverageRow & { publishedAt: Date; gradeUpdatedAt: Date } {
  if (!r.publishedAt || !r.gradeUpdatedAt) return false;
  if (r.timemodified && (r.timemodified > r.publishedAt || r.timemodified > r.gradeUpdatedAt)) return false;
  if (r.gradedVersion && r.versionHash && r.gradedVersion !== r.versionHash) return false;
  return true;
}

/** Every submission (optionally filtered), joined with what `isCovered` needs. */
export function coverageRows(db: Pick<Db, "select">, where?: SQL): CoverageRow[] {
  return db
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
    .leftJoin(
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
    .where(where)
    .all();
}
