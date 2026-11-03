import { and, desc, eq, inArray } from "drizzle-orm";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import { sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { courses, grades, publishLog, students, submissions } from "@/lib/db/schema";
import { loadTask } from "@/lib/allocation/access";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import { type MeetingMark, meetingMarks } from "@/lib/meetings/marks";
import { dayLabel } from "@/lib/meetings/dates";
import { olderSheetNotice } from "@/lib/grades/save";
import { isAllowlisted } from "@/lib/safety/guard";
import { getSafetyMode } from "@/lib/safety/mode";
import { effectiveReviewer } from "@/lib/review/reviewer";
import { reviewBucket } from "@/lib/review/state";
import { buildFeedback } from "./feedback";
import type { AssignmentInfo } from "./types";

export type PublishRowStatus =
  | "ready"
  | "awaiting_review"
  | "returned"
  | "approval_changed"
  | "changed"
  | "published"
  | "no_grade"
  | "needs_rescore"
  | "test_grade"
  | "no_moodle_id"
  | "out_of_range"
  | "not_gradable"
  /** S46: the course publishes only students who attended a TA meeting for the task, and this one did not. */
  | "no_meeting"
  /** S46: the switch is on with a minimum TA rating, and this student's attended meeting is rated below it (or not rated). */
  | "low_meeting_score";

/** Statuses an Apply sends. */
export const SENDABLE: readonly PublishRowStatus[] = ["ready", "changed"];

export interface PublishRow {
  studentId: number;
  name: string;
  code: string | null;
  moodleUserId: number | null;
  /** Final score (override ?? rubric + adjustments); null without a grade. */
  score: number | null;
  /** The comment-to-student as it would be sent. */
  feedback: string;
  status: PublishRowStatus;
  /** Why a row is not sendable, or what changed. */
  detail: string | null;
  /** Last successful publish (score and when). */
  lastPublished: { score: number; at: Date } | null;
  /** The last attempt failed (it is retried by the next Apply). */
  lastError: string | null;
  gradeId: number | null;
  /** S46: the student's TA meeting for this task (null: none logged). */
  meeting: MeetingMark | null;
}

/** "apply" sends to Moodle; "dry_run" (safe mode, no sandbox course) only records what would be sent. */
export type PublishMode = "apply" | "dry_run";

export interface PublishPreview {
  taskId: number;
  taskTitle: string;
  courseName: string;
  courseMoodleId: number;
  assignId: number;
  assignment: AssignmentInfo;
  mode: PublishMode;
  readOnly: boolean;
  includeAdjustments: boolean;
  /** Who reviews this course's grades: only they may Apply or Dry run (everyone else sees the preview read-only). */
  reviewer: { id: number; name: string } | null;
  /** The viewer is the reviewer and the course is writable. */
  canApply: boolean;
  /** S46: the course's "Only students who attended a TA meeting" switch. */
  requireMeeting: boolean;
  /** S46: with the switch on, the lowest TA rating (0–10) that may be published; null: any rating. */
  minMeetingScore: number | null;
  rows: PublishRow[];
}

/** S46: an attended meeting whose rating is below the course's minimum (an unrated one counts as below); false with no minimum. */
export function belowMinimum(meeting: MeetingMark | null, min: number | null): boolean {
  return min !== null && !!meeting?.attended && (meeting.score === null || meeting.score < min);
}

/** Safe mode turns Apply into a dry run unless the course is a sandbox course (live mode always applies). */
export function publishMode(db: Pick<Db, "select">, courseMoodleId: number): PublishMode {
  if (getSafetyMode(db).mode === "live") return "apply";
  return isAllowlisted("moodle_write", courseMoodleId) ? "apply" : "dry_run";
}

/**
 * The preview table: every student of the task with their final score, comment and what an Apply would do.
 * Pure database read plus the already-fetched Moodle assignment info; nothing is sent.
 */
export function buildPublishPreview(db: Db, actor: Actor, taskId: number, assignment: AssignmentInfo, opts: { includeAdjustments?: boolean } = {}): PublishPreview {
  assertAdmin(db, actor);
  const task = loadTask(db, taskId);
  if (task.courseId === null || task.assignId === null) throw new DomainError("not_linked", "This task is not linked to a Moodle assignment yet.");
  const course = db.select().from(courses).where(eq(courses.id, task.courseId)).get()!;
  const includeAdjustments = opts.includeAdjustments ?? false;
  const mode = publishMode(db, course.moodleCourseId);
  const live = getSafetyMode(db).mode === "live";
  const reviewer = effectiveReviewer(db, course.id);
  const readOnly = course.status === "archived" || task.removedAt !== null;
  const requireMeeting = course.publishRequiresMeeting;
  const minMeetingScore = course.publishMinMeetingScore;
  const meetings = meetingMarks(db, course.id, [taskId]);

  const scores = loadScores(db, [taskId]);
  const current = new Map(
    db
      .select()
      .from(grades)
      .where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true)))
      .all()
      .map((g) => [g.studentId, g] as const),
  );
  const submitted = db.select({ s: submissions.studentId }).from(submissions).where(and(eq(submissions.taskId, taskId), inArray(submissions.status, ["submitted", "reopened"]))).all();
  const ids = [...new Set([...submitted.map((s) => s.s), ...[...scores.keys()].map((k) => Number(k.split(":")[1]))])];
  const people = new Map(db.select().from(students).all().map((s) => [s.id, s]));

  const logs = db.select().from(publishLog).where(eq(publishLog.taskId, taskId)).orderBy(desc(publishLog.id)).all();
  const lastSent = new Map<number, (typeof logs)[number]>();
  const lastAttempt = new Map<number, (typeof logs)[number]>();
  for (const l of logs) {
    if (l.dryRun) continue;
    if (!lastAttempt.has(l.studentId)) lastAttempt.set(l.studentId, l);
    if (l.status === "sent" && !lastSent.has(l.studentId)) lastSent.set(l.studentId, l);
  }

  const rows: PublishRow[] = ids.map((studentId) => {
    const person = people.get(studentId);
    const score = scores.get(scoreKey(taskId, studentId)) ?? null;
    const grade = current.get(studentId) ?? null;
    const final = score?.final ?? null;
    const feedback = score
      ? buildFeedback({ comment: grade?.commentStudent ?? null, adjustments: score.adjustments, override: score.override }, includeAdjustments)
      : "";
    const sent = lastSent.get(studentId);
    const attempt = lastAttempt.get(studentId);
    const base = {
      studentId,
      name: person?.fullName ?? `Student #${studentId}`,
      code: person?.code ?? null,
      moodleUserId: person?.moodleUserId ?? null,
      score: final,
      feedback,
      lastPublished: sent ? { score: sent.score, at: sent.createdAt } : null,
      lastError: attempt && attempt.status === "failed" ? attempt.error : null,
      gradeId: grade?.id ?? null,
      meeting: meetings.get(scoreKey(taskId, studentId)) ?? null,
    };
    const row = (status: PublishRowStatus, detail: string | null = null): PublishRow => ({ ...base, status, detail });

    if (final === null) return row("no_grade", "No grade yet");
    if (person?.moodleUserId == null) return row("no_moodle_id", "The student has no Moodle user id (sync the course)");
    if (assignment.kind !== "points") return row("not_gradable", assignment.kind === "scale" ? "The Moodle assignment grades with a scale, not points" : "The Moodle assignment has no grade");
    if (assignment.maxGrade !== null && final > assignment.maxGrade) return row("out_of_range", `Above Moodle's maximum of ${assignment.maxGrade}`);
    if (final < 0) return row("out_of_range", "Moodle can't take a negative grade");
    if (grade) {
      // a grade the reviewer accepted on its own (older) sheet version publishes like any other (S51)
      const notice = olderSheetNotice(db, grade);
      if (notice && !notice.accepted) return row("needs_rescore", notice.text);
    }
    // only a grade the reviewing admin approved — and whose final score and comment still match the approval — goes out
    if (!grade) return row("no_grade", "No approved grade yet");
    const bucket = reviewBucket(grade, score);
    if (bucket === "to_review") return row("awaiting_review", "Waiting for the reviewing admin");
    if (bucket === "returned") return row("returned", "Returned to the grader");
    if (bucket === "changed") return row("approval_changed", "Changed after approval — the reviewer approves it again");
    // a test grade never goes out for real: live mode excludes it (safe mode only reaches sandbox courses)
    if (live && grade?.isTest) return row("test_grade", "Saved in safe mode — never published");
    // already in Moodle and unchanged stays "published" whatever the switch says; only something to send is held
    if (sent && sent.score === final && sent.feedbackHash === sha256(feedback)) return row("published", null);
    if (requireMeeting && !base.meeting?.attended) {
      return row("no_meeting", base.meeting ? `Absent from the TA meeting on ${dayLabel(base.meeting.date)} (${base.meeting.taName})` : "No TA meeting logged for this task");
    }
    if (requireMeeting && belowMinimum(base.meeting, minMeetingScore)) {
      return row("low_meeting_score", base.meeting?.score === null ? `TA meeting not rated; the minimum is ${minMeetingScore}/10` : `TA rating ${base.meeting?.score}/10 is below the minimum of ${minMeetingScore}/10`);
    }
    if (sent) return row("changed", `Changed since published (${sent.score} → ${final})`);
    return row("ready");
  });
  rows.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));

  return {
    taskId,
    taskTitle: task.title,
    courseName: course.name,
    courseMoodleId: course.moodleCourseId,
    assignId: task.assignId,
    assignment,
    mode,
    readOnly,
    includeAdjustments,
    reviewer: reviewer ? { id: reviewer.id, name: reviewer.fullName } : null,
    canApply: reviewer?.id === actor.id && !readOnly,
    requireMeeting,
    minMeetingScore,
    rows,
  };
}

export function summarize(rows: readonly PublishRow[]): Record<PublishRowStatus, number> {
  const out = { ready: 0, awaiting_review: 0, returned: 0, approval_changed: 0, changed: 0, published: 0, no_grade: 0, needs_rescore: 0, test_grade: 0, no_moodle_id: 0, out_of_range: 0, not_gradable: 0, no_meeting: 0, low_meeting_score: 0 } as Record<PublishRowStatus, number>;
  for (const r of rows) out[r.status] += 1;
  return out;
}
