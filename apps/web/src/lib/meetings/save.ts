import { and, eq, inArray } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { type Meeting, meetingFiles, meetingNotes, meetings, tasks } from "@/lib/db/schema";
import { tallinnDateInputValue } from "@/lib/format";
import { assertCourseWritable } from "@/lib/moodle/course-guard";
import { assertCanEditMeeting, assertMeetingAccess } from "./access";
import { isCalendarDay } from "./dates";
import { type IncomingFile, MEETING_FILES_MAX, type PreparedFile, prepareFiles, removeMeetingFiles, writeMeetingFiles } from "./files";

export const NOTE_MAX_CHARS = 5000;
export const NOTES_MAX = 20;
export const SCORE_MAX = 10;

export interface MeetingInput {
  meetingDate: string;
  /** null: general / other. */
  taskId: number | null;
  attended: boolean;
  /** 0–10 when attended; ignored (stored as null) when absent. */
  score: number | null;
  notes: string[];
}

type Tx = Pick<Db, "select" | "insert" | "update" | "delete">;

/** Check and tidy a meeting form: a real day not after today, a task of this course, a 0–10 score, the notes. */
export function cleanMeetingInput(db: Pick<Db, "select">, courseId: number, input: MeetingInput, now: Date, keepTaskId?: number | null): MeetingInput {
  if (!isCalendarDay(input.meetingDate)) throw new DomainError("invalid_date", "Choose the meeting date");
  if (input.meetingDate > tallinnDateInputValue(now)) throw new DomainError("invalid_date", "The meeting date can't be in the future");
  if (input.meetingDate < "2000-01-01") throw new DomainError("invalid_date", "Choose the meeting date");
  if (input.taskId !== null) {
    const task = db.select().from(tasks).where(eq(tasks.id, input.taskId)).get();
    const allowed = task && task.courseId === courseId && (!task.removedAt || task.id === keepTaskId);
    if (!allowed) throw new DomainError("invalid_task", "Choose a task of this course");
  }
  let score: number | null = null;
  if (input.attended && input.score !== null) {
    if (!Number.isInteger(input.score) || input.score < 0 || input.score > SCORE_MAX) {
      throw new DomainError("invalid_score", "The score is a whole number from 0 to 10");
    }
    score = input.score;
  }
  const notes = input.notes.map((n) => n.replace(/\r\n/g, "\n").trim()).filter((n) => n.length > 0);
  if (notes.length > NOTES_MAX) throw new DomainError("invalid_notes", `At most ${NOTES_MAX} comments per meeting`);
  if (notes.some((n) => n.length > NOTE_MAX_CHARS)) {
    throw new DomainError("invalid_notes", `A comment can be at most ${NOTE_MAX_CHARS.toLocaleString("en")} characters`);
  }
  return { meetingDate: input.meetingDate, taskId: input.taskId, attended: input.attended, score, notes };
}

function insertNotesAndFiles(tx: Tx, meetingId: number, notes: string[], files: readonly PreparedFile[], actor: Actor, now: Date): void {
  notes.forEach((body, position) => tx.insert(meetingNotes).values({ meetingId, position, body }).run());
  for (const f of files) {
    tx.insert(meetingFiles)
      .values({
        meetingId,
        storedName: f.storedName,
        originalName: f.originalName,
        mime: f.mime,
        bytes: f.bytes.byteLength,
        sha256: f.sha256,
        uploadedBy: actor.id,
        createdAt: now,
      })
      .run();
  }
}

/** Files are written first; if the database write then fails they are removed again, so no row points nowhere. */
async function withFiles<T>(dataDir: string, courseId: number, files: PreparedFile[], write: () => T): Promise<T> {
  try {
    await writeMeetingFiles(dataDir, courseId, files);
    return write();
  } catch (error) {
    await removeQuietly(dataDir, courseId, files.map((f) => f.storedName));
    throw error;
  }
}

/** Removing files after the rows are gone is best effort: a leftover file is harmless, a failed request is not. */
async function removeQuietly(dataDir: string, courseId: number, storedNames: string[]): Promise<void> {
  try {
    await removeMeetingFiles(dataDir, courseId, storedNames);
  } catch (error) {
    console.error("[meetings] could not remove attachment files", error);
  }
}

/** Log a meeting with a student of the TA's group (or any student, for an admin). */
export async function createMeeting(
  db: Db,
  dataDir: string,
  actor: Actor,
  courseId: number,
  studentId: number,
  input: MeetingInput,
  incoming: readonly IncomingFile[],
  now: Date = new Date(),
): Promise<Meeting> {
  assertCourseWritable(db, courseId);
  assertMeetingAccess(db, actor, courseId, studentId);
  const clean = cleanMeetingInput(db, courseId, input, now);
  const files = prepareFiles(incoming);
  return withFiles(dataDir, courseId, files, () =>
    db.transaction((tx) => {
      assertCourseWritable(tx, courseId);
      const meeting = tx
        .insert(meetings)
        .values({
          courseId,
          studentId,
          graderId: actor.id,
          taskId: clean.taskId,
          meetingDate: clean.meetingDate,
          attended: clean.attended,
          score: clean.score,
          createdAt: now,
          updatedAt: now,
          updatedBy: actor.id,
        })
        .returning()
        .get();
      insertNotesAndFiles(tx, meeting.id, clean.notes, files, actor, now);
      audit(
        tx,
        {
          actorId: actor.id,
          action: "meeting.create",
          target: `meeting:${meeting.id}`,
          meta: { studentId, date: clean.meetingDate, attended: clean.attended, score: clean.score, notes: clean.notes.length, files: files.length },
        },
        now,
      );
      return meeting;
    }),
  );
}

function loadMeeting(db: Pick<Db, "select">, courseId: number, studentId: number, meetingId: number): Meeting {
  const meeting = db
    .select()
    .from(meetings)
    .where(and(eq(meetings.id, meetingId), eq(meetings.courseId, courseId), eq(meetings.studentId, studentId)))
    .get();
  if (!meeting) throw new DomainError("meeting_not_found", "Meeting not found");
  return meeting;
}

/** Change a meeting: its fields and comments are replaced; `removeFileIds` go, new files are added. */
export async function updateMeeting(
  db: Db,
  dataDir: string,
  actor: Actor,
  courseId: number,
  studentId: number,
  meetingId: number,
  input: MeetingInput,
  incoming: readonly IncomingFile[],
  removeFileIds: readonly number[],
  now: Date = new Date(),
): Promise<Meeting> {
  assertCourseWritable(db, courseId);
  assertMeetingAccess(db, actor, courseId, studentId);
  const before = loadMeeting(db, courseId, studentId, meetingId);
  assertCanEditMeeting(actor, before);
  const clean = cleanMeetingInput(db, courseId, input, now, before.taskId);
  const current = db.select().from(meetingFiles).where(eq(meetingFiles.meetingId, meetingId)).all();
  const removing = current.filter((f) => removeFileIds.includes(f.id));
  const files = prepareFiles(incoming, current.length - removing.length);
  const updated = await withFiles(dataDir, courseId, files, () =>
    db.transaction((tx) => {
      assertCourseWritable(tx, courseId);
      const row = loadMeeting(tx, courseId, studentId, meetingId);
      assertCanEditMeeting(actor, row);
      // counted again inside the transaction: two edits at once must not pass the limit together
      const left = tx.select().from(meetingFiles).where(eq(meetingFiles.meetingId, meetingId)).all().filter((f) => !removeFileIds.includes(f.id));
      if (left.length + files.length > MEETING_FILES_MAX) {
        throw new DomainError("too_many_files", `A meeting can have at most ${MEETING_FILES_MAX} attachments`);
      }
      const next = tx
        .update(meetings)
        .set({ taskId: clean.taskId, meetingDate: clean.meetingDate, attended: clean.attended, score: clean.score, updatedAt: now, updatedBy: actor.id })
        .where(eq(meetings.id, meetingId))
        .returning()
        .get();
      tx.delete(meetingNotes).where(eq(meetingNotes.meetingId, meetingId)).run();
      if (removing.length > 0) {
        tx.delete(meetingFiles)
          .where(and(eq(meetingFiles.meetingId, meetingId), inArray(meetingFiles.id, removing.map((f) => f.id))))
          .run();
      }
      insertNotesAndFiles(tx, meetingId, clean.notes, files, actor, now);
      audit(
        tx,
        {
          actorId: actor.id,
          action: "meeting.update",
          target: `meeting:${meetingId}`,
          meta: {
            studentId,
            author: before.graderId,
            before: { date: before.meetingDate, attended: before.attended, score: before.score, taskId: before.taskId },
            after: { date: clean.meetingDate, attended: clean.attended, score: clean.score, taskId: clean.taskId },
            filesAdded: files.length,
            filesRemoved: removing.map((f) => f.originalName),
          },
        },
        now,
      );
      return next;
    }),
  );
  await removeQuietly(dataDir, courseId, removing.map((f) => f.storedName));
  return updated;
}

/** Delete a meeting with its comments and files. */
export async function deleteMeeting(
  db: Db,
  dataDir: string,
  actor: Actor,
  courseId: number,
  studentId: number,
  meetingId: number,
  now: Date = new Date(),
): Promise<void> {
  assertCourseWritable(db, courseId);
  assertMeetingAccess(db, actor, courseId, studentId);
  const stored = db.transaction((tx) => {
    assertCourseWritable(tx, courseId);
    const row = loadMeeting(tx, courseId, studentId, meetingId);
    assertCanEditMeeting(actor, row);
    const files = tx.select().from(meetingFiles).where(eq(meetingFiles.meetingId, meetingId)).all();
    const notes = tx.select().from(meetingNotes).where(eq(meetingNotes.meetingId, meetingId)).all();
    tx.delete(meetings).where(eq(meetings.id, meetingId)).run();
    audit(
      tx,
      {
        actorId: actor.id,
        action: "meeting.delete",
        target: `meeting:${meetingId}`,
        meta: {
          studentId,
          author: row.graderId,
          date: row.meetingDate,
          attended: row.attended,
          score: row.score,
          taskId: row.taskId,
          notes: notes.sort((a, b) => a.position - b.position).map((n) => n.body),
          files: files.map((f) => f.originalName),
        },
      },
      now,
    );
    return files.map((f) => f.storedName);
  });
  await removeQuietly(dataDir, courseId, stored);
}
