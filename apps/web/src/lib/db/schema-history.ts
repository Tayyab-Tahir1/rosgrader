import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { courses, students, tasks, users } from "./schema";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

/**
 * S19: a grader named in the imported workbook who has no account yet. Holds their history (pending_allocations)
 * until an invite made "for" them is redeemed; then the history moves to the new user.
 */
export const pendingGraders = sqliteTable(
  "pending_graders",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id),
    /** The name as written in the workbook's Grader column. */
    excelName: text("excel_name").notNull(),
    /** `foldName(excelName)`: one pending grader per name per course. */
    nameKey: text("name_key").notNull(),
    createdAt: timestamp("created_at").notNull(),
    claimedBy: integer("claimed_by").references(() => users.id),
    claimedAt: timestamp("claimed_at"),
  },
  (t) => [uniqueIndex("pending_graders_course_name_unique").on(t.courseId, t.nameKey)],
);

/** Workbook rows of a pending grader: who graded which student on which task, before they had an account. */
export const pendingAllocations = sqliteTable(
  "pending_allocations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id),
    pendingGraderId: integer("pending_grader_id")
      .notNull()
      .references(() => pendingGraders.id),
  },
  (t) => [
    uniqueIndex("pending_allocations_task_student_unique").on(t.taskId, t.studentId),
    index("pending_allocations_grader_idx").on(t.pendingGraderId),
  ],
);

export const EXTERNAL_GRADE_SOURCES = ["moodle", "excel"] as const;
export type ExternalGradeSource = (typeof EXTERNAL_GRADE_SOURCES)[number];

/**
 * Grades that were given outside the app (history only). They are never published, re-sent or used as the app's
 * own grade; `graderLabel` is a display string and never linked to a user.
 */
export const externalGrades = sqliteTable(
  "external_grades",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id),
    source: text("source", { enum: EXTERNAL_GRADE_SOURCES }).notNull(),
    grade: real("grade"),
    graderLabel: text("grader_label"),
    gradedAt: timestamp("graded_at"),
    importedAt: timestamp("imported_at").notNull(),
  },
  (t) => [uniqueIndex("external_grades_task_student_source_unique").on(t.taskId, t.studentId, t.source)],
);

export type PendingGrader = typeof pendingGraders.$inferSelect;
export type PendingAllocation = typeof pendingAllocations.$inferSelect;
export type ExternalGrade = typeof externalGrades.$inferSelect;
