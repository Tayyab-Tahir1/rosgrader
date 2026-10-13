import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { courses, students, tasks, users } from "./schema";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

/** How a Moodle group got its TA: a teacher member, the group's name, or an admin's choice (never overwritten). */
export const GROUP_MAPPED_BY = ["member", "name", "admin"] as const;
export type GroupMappedBy = (typeof GROUP_MAPPED_BY)[number];

export const GROUP_MEMBER_KINDS = ["student", "teacher"] as const;
export type GroupMemberKind = (typeof GROUP_MEMBER_KINDS)[number];

/**
 * S45: the course's Moodle groups, as the participants list reports them. IAS0220 has one group per TA, named after
 * the TA; `graderId` is the app user whose meeting list holds the group's students.
 */
export const moodleGroups = sqliteTable(
  "moodle_groups",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    moodleGroupId: integer("moodle_group_id").notNull(),
    name: text("name").notNull(),
    graderId: integer("grader_id").references(() => users.id),
    mappedBy: text("mapped_by", { enum: GROUP_MAPPED_BY }),
    /** Set when the group was missing from the last sync that saw groups; its members are gone too. */
    removedAt: timestamp("removed_at"),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (t) => [uniqueIndex("moodle_groups_course_group_unique").on(t.courseId, t.moodleGroupId)],
);

/** S45: who is in each group as of the last sync that saw groups (students and teachers). */
export const moodleGroupMembers = sqliteTable(
  "moodle_group_members",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    groupId: integer("group_id")
      .notNull()
      .references(() => moodleGroups.id, { onDelete: "cascade" }),
    moodleUserId: integer("moodle_user_id").notNull(),
    kind: text("kind", { enum: GROUP_MEMBER_KINDS }).notNull(),
    /** The roster row for a student member; null for teachers. */
    studentId: integer("student_id").references(() => students.id),
    email: text("email"),
    fullName: text("full_name").notNull(),
  },
  (t) => [
    uniqueIndex("moodle_group_members_unique").on(t.groupId, t.moodleUserId),
    index("moodle_group_members_student_idx").on(t.studentId),
  ],
);

/** S45: one weekly TA meeting with a student (or a missed one). */
export const meetings = sqliteTable(
  "meetings",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id),
    /** The TA who logged it. */
    graderId: integer("grader_id")
      .notNull()
      .references(() => users.id),
    /** The task discussed; null: general / other. */
    taskId: integer("task_id").references(() => tasks.id),
    /** Tallinn calendar day, "2026-10-12". */
    meetingDate: text("meeting_date").notNull(),
    attended: integer("attended", { mode: "boolean" }).notNull(),
    /** 0–10, only when the student attended; null when absent or not rated. */
    score: integer("score"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
    updatedBy: integer("updated_by")
      .notNull()
      .references(() => users.id),
  },
  (t) => [index("meetings_course_student_date_idx").on(t.courseId, t.studentId, t.meetingDate)],
);

/** S45: a meeting's comment boxes, in the order the TA wrote them. */
export const meetingNotes = sqliteTable(
  "meeting_notes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    meetingId: integer("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    body: text("body").notNull(),
  },
  (t) => [index("meeting_notes_meeting_idx").on(t.meetingId)],
);

/** S45: images and PDFs attached to a meeting; the bytes live in `<dataDir>/meetings/<courseId>/<storedName>`. */
export const meetingFiles = sqliteTable(
  "meeting_files",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    meetingId: integer("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    storedName: text("stored_name").notNull(),
    originalName: text("original_name").notNull(),
    mime: text("mime").notNull(),
    bytes: integer("bytes").notNull(),
    sha256: text("sha256").notNull(),
    uploadedBy: integer("uploaded_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [index("meeting_files_meeting_idx").on(t.meetingId)],
);

export type MoodleGroup = typeof moodleGroups.$inferSelect;
export type MoodleGroupMember = typeof moodleGroupMembers.$inferSelect;
export type Meeting = typeof meetings.$inferSelect;
export type MeetingNote = typeof meetingNotes.$inferSelect;
export type MeetingFile = typeof meetingFiles.$inferSelect;
