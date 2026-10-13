import { and, eq, inArray, isNull } from "drizzle-orm";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courseStudents, type Meeting, type MeetingFile, meetingFiles, meetings, moodleGroupMembers, moodleGroups, type MoodleGroup, students } from "@/lib/db/schema";
import { isStudentOnly } from "./groups-sync";

type Reader = Pick<Db, "select">;

export interface RosterStudent {
  id: number;
  fullName: string;
  firstName: string | null;
  code: string | null;
  email: string | null;
  groups: string[];
}

/** The live Moodle groups whose TA is this user. */
export function groupsOf(db: Reader, courseId: number, graderId: number): MoodleGroup[] {
  return db
    .select()
    .from(moodleGroups)
    .where(and(eq(moodleGroups.courseId, courseId), eq(moodleGroups.graderId, graderId), isNull(moodleGroups.removedAt)))
    .all()
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The students in the given groups whose only Moodle role is student (S45: people who are also teachers, and
 * teachers, are never on a meeting list), sorted by name.
 */
export function studentsInGroups(db: Reader, courseId: number, groups: readonly MoodleGroup[]): RosterStudent[] {
  if (groups.length === 0) return [];
  const names = new Map(groups.map((g) => [g.id, g.name]));
  const rows = db
    .select({
      groupId: moodleGroupMembers.groupId,
      id: students.id,
      fullName: students.fullName,
      firstName: students.firstName,
      code: students.code,
      email: students.email,
      roles: courseStudents.moodleRoles,
    })
    .from(moodleGroupMembers)
    .innerJoin(students, eq(students.id, moodleGroupMembers.studentId))
    .innerJoin(courseStudents, and(eq(courseStudents.studentId, students.id), eq(courseStudents.courseId, courseId)))
    .where(and(inArray(moodleGroupMembers.groupId, [...names.keys()]), eq(moodleGroupMembers.kind, "student")))
    .all();
  const byId = new Map<number, RosterStudent>();
  for (const r of rows) {
    if (!isStudentOnly(r.roles)) continue;
    const seen = byId.get(r.id);
    const group = names.get(r.groupId)!;
    if (seen) {
      if (!seen.groups.includes(group)) byId.set(r.id, { ...seen, groups: [...seen.groups, group] });
      continue;
    }
    byId.set(r.id, { id: r.id, fullName: r.fullName, firstName: r.firstName, code: r.code, email: r.email, groups: [group] });
  }
  return [...byId.values()].sort((a, b) => a.fullName.localeCompare(b.fullName));
}

/** A TA's own students: everyone (student role only) in the groups mapped to them. */
export function myStudents(db: Reader, courseId: number, graderId: number): RosterStudent[] {
  return studentsInGroups(db, courseId, groupsOf(db, courseId, graderId));
}

/**
 * Admins see every student of the course; a TA sees the students currently in their groups, with the whole meeting
 * history (also entries an earlier TA logged). Throws for a student outside the TA's groups (or, for an admin, the
 * course).
 */
export function assertMeetingAccess(db: Reader, actor: Actor, courseId: number, studentId: number): void {
  const enrolled = db
    .select({ id: courseStudents.id })
    .from(courseStudents)
    .where(and(eq(courseStudents.courseId, courseId), eq(courseStudents.studentId, studentId)))
    .get();
  if (actor.role === "admin") {
    if (!enrolled) throw new DomainError("student_not_found", "Student not found in this course");
    return;
  }
  // a TA gets the same answer for an unknown id as for another group's student: ids can't be probed
  if (!enrolled || !myStudents(db, courseId, actor.id).some((s) => s.id === studentId)) {
    throw new AccessDeniedError("This student is not in your group");
  }
}

/** Only the TA who logged a meeting, or an admin, may change or delete it. */
export function canEditMeeting(actor: Actor, meeting: Pick<Meeting, "graderId">): boolean {
  return actor.role === "admin" || meeting.graderId === actor.id;
}

export function assertCanEditMeeting(actor: Actor, meeting: Pick<Meeting, "graderId">): void {
  if (!canEditMeeting(actor, meeting)) throw new AccessDeniedError("Only the TA who logged this meeting, or an admin, can change it");
}

/** An attachment the actor may open: one of the student's meetings in the course, same rule as the log itself. */
export function readableMeetingFile(db: Reader, actor: Actor, courseId: number, studentId: number, fileId: number): MeetingFile {
  assertMeetingAccess(db, actor, courseId, studentId);
  const row = db
    .select({ f: meetingFiles })
    .from(meetingFiles)
    .innerJoin(meetings, eq(meetings.id, meetingFiles.meetingId))
    .where(and(eq(meetingFiles.id, fileId), eq(meetings.courseId, courseId), eq(meetings.studentId, studentId)))
    .get();
  if (!row) throw new DomainError("file_not_found", "File not found");
  return row.f;
}
