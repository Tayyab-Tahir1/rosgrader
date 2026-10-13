import { and, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { Db } from "@/lib/db/db";
import { meetingFiles, meetingNotes, meetings, moodleGroupMembers, moodleGroups, students, tasks, users } from "@/lib/db/schema";
import { daysBefore } from "./dates";

type Reader = Pick<Db, "select">;

export interface MeetingFileView {
  id: number;
  name: string;
  mime: string;
  bytes: number;
}

export interface MeetingView {
  id: number;
  studentId: number;
  meetingDate: string;
  attended: boolean;
  score: number | null;
  taskId: number | null;
  taskTitle: string | null;
  graderId: number;
  graderName: string;
  graderEmail: string;
  createdAt: Date;
  updatedAt: Date;
  updatedByName: string;
  notes: string[];
  files: MeetingFileView[];
}

export interface CourseMeetingRow extends MeetingView {
  studentName: string;
  studentCode: string | null;
  studentEmail: string | null;
  groups: string[];
}

export interface MeetingFilters {
  graderId?: number;
  /** A task id, or "general" for meetings not about one task. */
  task?: number | "general";
  attended?: boolean;
  /** Calendar days, inclusive. */
  from?: string;
  to?: string;
  /** Student name or code, case-insensitive. */
  q?: string;
  studentIds?: readonly number[];
}

const editor = alias(users, "editor");

function load(db: Reader, where: SQL | undefined): CourseMeetingRow[] {
  const rows = db
    .select({
      m: meetings,
      taskTitle: tasks.title,
      graderName: users.fullName,
      graderEmail: users.email,
      updatedByName: editor.fullName,
      studentName: students.fullName,
      studentCode: students.code,
      studentEmail: students.email,
    })
    .from(meetings)
    .innerJoin(users, eq(users.id, meetings.graderId))
    .innerJoin(editor, eq(editor.id, meetings.updatedBy))
    .innerJoin(students, eq(students.id, meetings.studentId))
    .leftJoin(tasks, eq(tasks.id, meetings.taskId))
    .where(where)
    .orderBy(desc(meetings.meetingDate), desc(meetings.id))
    .all();
  const ids = rows.map((r) => r.m.id);
  const notes = new Map<number, { position: number; body: string }[]>();
  const files = new Map<number, MeetingFileView[]>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    for (const n of db.select().from(meetingNotes).where(inArray(meetingNotes.meetingId, chunk)).all()) {
      notes.set(n.meetingId, [...(notes.get(n.meetingId) ?? []), n]);
    }
    for (const f of db.select().from(meetingFiles).where(inArray(meetingFiles.meetingId, chunk)).orderBy(meetingFiles.id).all()) {
      files.set(f.meetingId, [...(files.get(f.meetingId) ?? []), { id: f.id, name: f.originalName, mime: f.mime, bytes: f.bytes }]);
    }
  }
  const groups = rows.length > 0 ? groupNamesByStudent(db, rows[0].m.courseId) : new Map<number, string[]>();
  return rows.map((r) => ({
    id: r.m.id,
    studentId: r.m.studentId,
    meetingDate: r.m.meetingDate,
    attended: r.m.attended,
    score: r.m.score,
    taskId: r.m.taskId,
    taskTitle: r.taskTitle,
    graderId: r.m.graderId,
    graderName: r.graderName,
    graderEmail: r.graderEmail,
    createdAt: r.m.createdAt,
    updatedAt: r.m.updatedAt,
    updatedByName: r.updatedByName,
    notes: (notes.get(r.m.id) ?? []).sort((a, b) => a.position - b.position).map((n) => n.body),
    files: files.get(r.m.id) ?? [],
    studentName: r.studentName,
    studentCode: r.studentCode,
    studentEmail: r.studentEmail,
    groups: groups.get(r.m.studentId) ?? [],
  }));
}

/** One student's meetings in the course, newest first (every TA's, so a new TA sees the history). */
export function studentMeetings(db: Reader, courseId: number, studentId: number): CourseMeetingRow[] {
  return load(db, and(eq(meetings.courseId, courseId), eq(meetings.studentId, studentId)));
}

/** The course's meetings, newest first, filtered for the admin table and the Excel export. */
export function courseMeetings(db: Reader, courseId: number, filters: MeetingFilters = {}): CourseMeetingRow[] {
  const where: SQL[] = [eq(meetings.courseId, courseId)];
  if (filters.graderId !== undefined) where.push(eq(meetings.graderId, filters.graderId));
  if (filters.task === "general") where.push(isNull(meetings.taskId));
  else if (filters.task !== undefined) where.push(eq(meetings.taskId, filters.task));
  if (filters.attended !== undefined) where.push(eq(meetings.attended, filters.attended));
  if (filters.studentIds) where.push(inArray(meetings.studentId, [...filters.studentIds]));
  const q = filters.q?.trim().toLowerCase();
  return load(db, and(...where)).filter(
    (r) =>
      (!filters.from || r.meetingDate >= filters.from) &&
      (!filters.to || r.meetingDate <= filters.to) &&
      (!q || r.studentName.toLowerCase().includes(q) || (r.studentCode ?? "").includes(q)),
  );
}

/** Each student's live Moodle groups in the course. */
export function groupNamesByStudent(db: Reader, courseId: number): Map<number, string[]> {
  const rows = db
    .select({ studentId: moodleGroupMembers.studentId, name: moodleGroups.name })
    .from(moodleGroupMembers)
    .innerJoin(moodleGroups, eq(moodleGroups.id, moodleGroupMembers.groupId))
    .where(and(eq(moodleGroups.courseId, courseId), isNull(moodleGroups.removedAt), eq(moodleGroupMembers.kind, "student")))
    .all();
  const out = new Map<number, string[]>();
  for (const r of rows) if (r.studentId !== null) out.set(r.studentId, [...(out.get(r.studentId) ?? []), r.name].sort());
  return out;
}

export interface StudentStats {
  meetings: number;
  attended: number;
  absent: number;
  /** Mean of the rated attended meetings; null when none was rated. */
  avgScore: number | null;
  last: { date: string; attended: boolean; taskTitle: string | null } | null;
}

/** Per-student totals from a list of meetings (newest first, as the queries return them). */
export function statsOf(rows: readonly MeetingView[]): Map<number, StudentStats> {
  const acc = new Map<number, Omit<StudentStats, "avgScore"> & { sum: number; rated: number }>();
  for (const r of rows) {
    const s = acc.get(r.studentId) ?? { meetings: 0, attended: 0, absent: 0, last: null, sum: 0, rated: 0 };
    const rated = r.attended && r.score !== null;
    acc.set(r.studentId, {
      meetings: s.meetings + 1,
      attended: s.attended + (r.attended ? 1 : 0),
      absent: s.absent + (r.attended ? 0 : 1),
      last: s.last ?? { date: r.meetingDate, attended: r.attended, taskTitle: r.taskTitle },
      sum: s.sum + (rated ? (r.score ?? 0) : 0),
      rated: s.rated + (rated ? 1 : 0),
    });
  }
  return new Map(
    [...acc].map(([id, { sum, rated, ...rest }]) => [id, { ...rest, avgScore: rated > 0 ? sum / rated : null }]),
  );
}

/** Days with absences among these students, newest first: for "Email absentees". */
export function absenceDays(rows: readonly MeetingView[], limit = 8): { date: string; studentIds: number[] }[] {
  const days = new Map<string, Set<number>>();
  for (const r of rows) if (!r.attended) days.set(r.meetingDate, (days.get(r.meetingDate) ?? new Set()).add(r.studentId));
  return [...days]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .slice(0, limit)
    .map(([date, ids]) => ({ date, studentIds: [...ids] }));
}

export interface GraderStats {
  graderId: number;
  graderName: string;
  graderEmail: string;
  groups: string[];
  students: number;
  meetings: number;
  attended: number;
  avgScore: number | null;
  /** Students of the TA's groups without a meeting in the last 7 days. */
  notMetRecently: number;
}

/** Per-TA totals for the admin view: every TA with a group, plus anyone who logged a meeting. */
export function graderStats(db: Reader, courseId: number, rows: readonly CourseMeetingRow[], today: string, rosterOf: (graderId: number) => number[]): GraderStats[] {
  const mapped = db
    .select({ id: users.id, name: users.fullName, email: users.email, group: moodleGroups.name })
    .from(moodleGroups)
    .innerJoin(users, eq(users.id, moodleGroups.graderId))
    .where(and(eq(moodleGroups.courseId, courseId), isNull(moodleGroups.removedAt)))
    .all();
  const people = new Map<number, { name: string; email: string; groups: string[] }>();
  for (const m of mapped) {
    const p = people.get(m.id) ?? { name: m.name, email: m.email, groups: [] };
    people.set(m.id, { ...p, groups: [...p.groups, m.group].sort() });
  }
  for (const r of rows) if (!people.has(r.graderId)) people.set(r.graderId, { name: r.graderName, email: r.graderEmail, groups: [] });
  const since = daysBefore(today, 6);
  return [...people]
    .map(([graderId, p]) => {
      const mine = rows.filter((r) => r.graderId === graderId);
      const rated = mine.filter((r) => r.attended && r.score !== null);
      const roster = rosterOf(graderId);
      const metRecently = new Set(rows.filter((r) => r.meetingDate >= since && r.meetingDate <= today).map((r) => r.studentId));
      return {
        graderId,
        graderName: p.name,
        graderEmail: p.email,
        groups: p.groups,
        students: roster.length,
        meetings: mine.length,
        attended: mine.filter((r) => r.attended).length,
        avgScore: rated.length > 0 ? rated.reduce((a, r) => a + (r.score ?? 0), 0) / rated.length : null,
        notMetRecently: roster.filter((id) => !metRecently.has(id)).length,
      };
    })
    .sort((a, b) => a.graderName.localeCompare(b.graderName));
}
