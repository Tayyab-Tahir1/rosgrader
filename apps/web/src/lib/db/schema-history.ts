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

export const SHEET_GRADING_SOURCES = ["sheet", "upload"] as const;

/**
 * S26: one grading from a Google Forms responses sheet (a "Form responses 1" row plus its Numeric `Grade`), imported
 * as history. One row per submission — regrades and second graders stay separate rows, and the latest per
 * (task, student) is the result. Never published, never re-sent and never the app's own grade. The grader is a user,
 * a pending grader (moved to the user on claim) or only a label.
 */
export const sheetGradings = sqliteTable(
  "sheet_gradings",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id),
    graderUserId: integer("grader_user_id").references(() => users.id),
    pendingGraderId: integer("pending_grader_id").references(() => pendingGraders.id),
    /** Email or code from the sheet, shown when no user is linked. */
    graderLabel: text("grader_label").notNull(),
    gradedAt: timestamp("graded_at").notNull(),
    grade: real("grade"),
    /** Criterion [row] → chosen option, from the responses tab. */
    answers: text("answers", { mode: "json" }).$type<Record<string, string>>().notNull(),
    commentStudent: text("comment_student"),
    /** Admin-only: never sent to a grader's page. */
    commentTeachers: text("comment_teachers"),
    source: text("source", { enum: SHEET_GRADING_SOURCES }).notNull(),
    /** The linked sheet's id, or the uploaded file's sha256. */
    sourceRef: text("source_ref").notNull(),
    /** `<timestamp ms>|<student code>|<grader email or code>`: the same sheet row on every import. */
    rowKey: text("row_key").notNull(),
    importedAt: timestamp("imported_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("sheet_gradings_task_row_unique").on(t.taskId, t.rowKey),
    index("sheet_gradings_student_idx").on(t.studentId),
    index("sheet_gradings_grader_idx").on(t.graderUserId),
    index("sheet_gradings_pending_idx").on(t.pendingGraderId),
  ],
);

export type SheetGrading = typeof sheetGradings.$inferSelect;

export interface SheetSyncUnmatched {
  /** The submission's row key (row numbers of the two tabs can collide). */
  key: string;
  row: number;
  /**
   * "code_only": the grader code is a user's but the row's email is not — listed to confirm, never attributed.
   * "code_no_email": attributed by the grader code on a row without an email — listed so the admin can check.
   */
  reason: "student" | "grader" | "code_only" | "code_no_email";
  text: string;
}

/**
 * S26: the last sync of a task's linked responses sheet (nightly or "Sync now"). A failure (no service account, sheet
 * not shared, network) is shown on the task and retried on the next run; unmatched rows are listed so the admin can fix
 * a code or add a pending grader — they are never guessed.
 */
export const sheetSyncs = sqliteTable("sheet_syncs", {
  taskId: integer("task_id")
    .primaryKey()
    .references(() => tasks.id),
  lastRunAt: timestamp("last_run_at").notNull(),
  lastSuccessAt: timestamp("last_success_at"),
  ok: integer("ok", { mode: "boolean" }).notNull(),
  error: text("error"),
  counts: text("counts", { mode: "json" }).$type<Record<string, number>>(),
  unmatched: text("unmatched", { mode: "json" }).$type<SheetSyncUnmatched[]>(),
});

export type SheetSync = typeof sheetSyncs.$inferSelect;

/**
 * S26b: "this sheet email is …" — an admin's link from an email a responses sheet uses (TalTech aliases often differ
 * from the app email and the Uni-ID username) to an app user or to a pending grader (an Excel name). Exactly one of
 * the two is set (enforced in lib/history/responses/links.ts). Used by uploads and syncs alike; a pending grader's
 * links move to the user when the invite is claimed.
 */
export const graderEmailLinks = sqliteTable(
  "grader_email_links",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** Trimmed, lower case. */
    email: text("email").notNull(),
    userId: integer("user_id").references(() => users.id),
    pendingGraderId: integer("pending_grader_id").references(() => pendingGraders.id),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [uniqueIndex("grader_email_links_email_unique").on(t.email), index("grader_email_links_user_idx").on(t.userId), index("grader_email_links_pending_idx").on(t.pendingGraderId)],
);

export type GraderEmailLink = typeof graderEmailLinks.$inferSelect;

/**
 * S26b: a first sign-in whose email nobody vouched for matched imported rows: the admin confirms (link + attach) or
 * dismisses it on Admin → Import/Export. Open while `resolvedAt` is null.
 */
export const graderLinkSuggestions = sqliteTable(
  "grader_link_suggestions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    /** Trimmed, lower case. */
    email: text("email").notNull(),
    /** Rows matching at sign-in (the list shows the current count). */
    rows: integer("rows").notNull(),
    createdAt: timestamp("created_at").notNull(),
    resolvedAt: timestamp("resolved_at"),
    resolution: text("resolution", { enum: ["linked", "dismissed"] }),
    resolvedBy: integer("resolved_by").references(() => users.id),
  },
  (t) => [index("grader_link_suggestions_user_idx").on(t.userId)],
);

export type GraderLinkSuggestion = typeof graderLinkSuggestions.$inferSelect;
