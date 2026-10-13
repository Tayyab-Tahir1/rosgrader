import "server-only";
import type { Db } from "@/lib/db/db";
import { tallinnDateInputValue } from "@/lib/format";
import { groupsOf, studentsInGroups } from "@/lib/meetings/access";
import type { MeetingsWorkbook, StudentSummaryRow } from "@/lib/meetings/export";
import { courseMeetings, graderStats, type MeetingFilters, statsOf } from "@/lib/meetings/queries";

/** Everything the admin's All meetings page and its Excel export show, for one course and filter. */
export function allMeetingsModel(db: Db, courseId: number, filters: MeetingFilters, now: Date = new Date()): MeetingsWorkbook {
  const everything = courseMeetings(db, courseId);
  const meetings = courseMeetings(db, courseId, filters);
  const rosters = new Map<number, number[]>();
  const rosterOf = (graderId: number) => {
    if (!rosters.has(graderId)) rosters.set(graderId, studentsInGroups(db, courseId, groupsOf(db, courseId, graderId)).map((s) => s.id));
    return rosters.get(graderId)!;
  };
  const graders = graderStats(db, courseId, everything, tallinnDateInputValue(now), rosterOf).filter((g) => filters.graderId === undefined || g.graderId === filters.graderId);

  const stats = statsOf(meetings);
  const students = new Map<number, StudentSummaryRow>();
  for (const m of meetings) {
    const row = students.get(m.studentId) ?? { name: m.studentName, code: m.studentCode, email: m.studentEmail, groups: m.groups, graders: [], stats: stats.get(m.studentId) };
    if (!row.graders.includes(m.graderName)) row.graders.push(m.graderName);
    students.set(m.studentId, row);
  }
  return { meetings, students: [...students.values()].sort((a, b) => a.name.localeCompare(b.name)), graders };
}
