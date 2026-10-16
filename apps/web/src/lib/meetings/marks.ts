import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { meetings, users } from "@/lib/db/schema";
import { scoreKey } from "@/lib/grades/repo";
import { type MarkInput, type MeetingMark, markOf } from "./mark-view";

export { type MeetingMark, meetingSummary } from "./mark-view";

type Reader = Pick<Db, "select">;

/**
 * S46: each student's TA meeting per task of the course, keyed `scoreKey(taskId, studentId)` — one light query (no
 * notes or files). Callers decide who sees it: the overview, Review and Publish are admin pages.
 */
export function meetingMarks(db: Reader, courseId: number, taskIds?: readonly number[]): Map<string, MeetingMark> {
  const out = new Map<string, MeetingMark>();
  if (taskIds?.length === 0) return out;
  const rows = db
    .select({ taskId: meetings.taskId, studentId: meetings.studentId, attended: meetings.attended, score: meetings.score, taName: users.fullName, date: meetings.meetingDate })
    .from(meetings)
    .innerJoin(users, eq(users.id, meetings.graderId))
    .where(and(eq(meetings.courseId, courseId), isNotNull(meetings.taskId), taskIds ? inArray(meetings.taskId, [...taskIds]) : undefined))
    .orderBy(desc(meetings.meetingDate), desc(meetings.id))
    .all();
  const grouped = new Map<string, MarkInput[]>();
  for (const r of rows) {
    const key = scoreKey(r.taskId!, r.studentId);
    grouped.set(key, [...(grouped.get(key) ?? []), r]);
  }
  for (const [key, list] of grouped) out.set(key, markOf(list)!);
  return out;
}
