import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const ROLES = ["admin", "grader"] as const;
export type Role = (typeof ROLES)[number];

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

export const users = sqliteTable(
  "users",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    role: text("role", { enum: ROLES }).notNull(),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    invitedBy: integer("invited_by").references((): AnySQLiteColumn => users.id),
    moodleUserId: integer("moodle_user_id"),
    username: text("username").notNull(),
    email: text("email").notNull(),
    fullName: text("full_name").notNull(),
    graderCode: text("grader_code"),
    encMoodleToken: text("enc_moodle_token"),
    createdAt: timestamp("created_at").notNull(),
    lastLoginAt: timestamp("last_login_at"),
  },
  (t) => [
    uniqueIndex("users_email_unique").on(sql`lower(${t.email})`),
    uniqueIndex("users_grader_code_unique").on(sql`lower(${t.graderCode})`),
    uniqueIndex("users_moodle_user_id_unique").on(t.moodleUserId),
  ],
);

export const aiKeys = sqliteTable(
  "ai_keys",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    encKey: text("enc_key").notNull(),
    label: text("label"),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [index("ai_keys_user_idx").on(t.userId)],
);

export const sessions = sqliteTable(
  "sessions",
  {
    /** sha256 of the random cookie token — the plain token is never stored. */
    id: text("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
    userAgent: text("user_agent"),
  },
  (t) => [index("sessions_user_idx").on(t.userId), index("sessions_expires_idx").on(t.expiresAt)],
);

export const invites = sqliteTable(
  "invites",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    tokenHash: text("token_hash").notNull(),
    role: text("role", { enum: ROLES }).notNull(),
    boundEmail: text("bound_email"),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    usedBy: integer("used_by").references(() => users.id),
    usedAt: timestamp("used_at"),
    revokedAt: timestamp("revoked_at"),
  },
  (t) => [uniqueIndex("invites_token_hash_unique").on(t.tokenHash)],
);

export const CODE_SOURCES = ["moodle", "excel", "manual"] as const;

export const students = sqliteTable(
  "students",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    moodleUserId: integer("moodle_user_id"),
    fullName: text("full_name").notNull(),
    email: text("email"),
    code: text("code"),
    codeSource: text("code_source", { enum: CODE_SOURCES }),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("students_moodle_user_id_unique").on(t.moodleUserId),
    uniqueIndex("students_code_unique").on(t.code),
  ],
);

export const tasks = sqliteTable(
  "tasks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    moodleCmid: integer("moodle_cmid"),
    assignId: integer("assign_id"),
    formUrl: text("form_url"),
    responsesSheetId: text("responses_sheet_id"),
    specId: text("spec_id"),
    weights: text("weights", { mode: "json" }).$type<Record<string, number>>(),
    dueAt: timestamp("due_at"),
    cutoffAt: timestamp("cutoff_at"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [uniqueIndex("tasks_slug_unique").on(t.slug)],
);

export const SUBMISSION_STATUSES = ["new", "draft", "submitted", "reopened"] as const;

export type SubmissionFile = { name: string; size: number; url?: string; mime?: string };

export const submissions = sqliteTable(
  "submissions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id),
    status: text("status", { enum: SUBMISSION_STATUSES }).notNull(),
    timemodified: timestamp("timemodified"),
    late: integer("late", { mode: "boolean" }).notNull().default(false),
    extensionUntil: timestamp("extension_until"),
    versionHash: text("version_hash"),
    files: text("files", { mode: "json" }).$type<SubmissionFile[]>(),
    syncedAt: timestamp("synced_at"),
  },
  (t) => [uniqueIndex("submissions_task_student_unique").on(t.taskId, t.studentId)],
);

export const allocations = sqliteTable(
  "allocations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id),
    graderId: integer("grader_id")
      .notNull()
      .references(() => users.id),
    assignedBy: integer("assigned_by").references(() => users.id),
    assignedAt: timestamp("assigned_at").notNull(),
    overrideConfirmed: integer("override_confirmed", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [
    uniqueIndex("allocations_task_student_unique").on(t.taskId, t.studentId),
    index("allocations_grader_idx").on(t.graderId, t.taskId),
  ],
);

export const grades = sqliteTable(
  "grades",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id),
    graderId: integer("grader_id")
      .notNull()
      .references(() => users.id),
    answers: text("answers", { mode: "json" }).$type<Record<string, string>>().notNull(),
    commentStudent: text("comment_student"),
    commentTeachers: text("comment_teachers"),
    points: real("points"),
    sheetRow: integer("sheet_row"),
    isCurrent: integer("is_current", { mode: "boolean" }).notNull().default(true),
    publishedAt: timestamp("published_at"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("grades_current_unique")
      .on(t.taskId, t.studentId)
      .where(sql`${t.isCurrent} = 1`),
    index("grades_student_idx").on(t.studentId),
    index("grades_grader_idx").on(t.graderId),
  ],
);

export const ANALYSIS_STATUSES = ["queued", "running", "done", "failed"] as const;

export const analysisRuns = sqliteTable(
  "analysis_runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    submissionId: integer("submission_id")
      .notNull()
      .references(() => submissions.id),
    versionHash: text("version_hash").notNull(),
    status: text("status", { enum: ANALYSIS_STATUSES }).notNull(),
    report: text("report", { mode: "json" }).$type<unknown>(),
    durations: text("durations", { mode: "json" }).$type<Record<string, number>>(),
    startedAt: timestamp("started_at").notNull(),
    finishedAt: timestamp("finished_at"),
  },
  (t) => [index("analysis_runs_submission_idx").on(t.submissionId, t.versionHash)],
);

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    actorId: integer("actor_id").references(() => users.id),
    action: text("action").notNull(),
    target: text("target"),
    meta: text("meta", { mode: "json" }).$type<Record<string, unknown>>(),
    at: timestamp("at").notNull(),
  },
  (t) => [index("audit_log_at_idx").on(t.at), index("audit_log_actor_idx").on(t.actorId)],
);

export type User = typeof users.$inferSelect;
export type Invite = typeof invites.$inferSelect;
export type Session = typeof sessions.$inferSelect;
