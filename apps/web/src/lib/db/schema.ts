import { sql } from "drizzle-orm";
import { pendingGraders } from "./schema-history";
import { type AnySQLiteColumn, index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const ROLES = ["admin", "grader"] as const;
export type Role = (typeof ROLES)[number];

export interface MoodleCapabilities {
  checkedAt: string;
  available: string[];
  missing: string[];
}

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

export const AUTH_METHODS = ["microsoft", "uniid", "manual", "dev", "password"] as const;
export type AuthMethod = (typeof AUTH_METHODS)[number];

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
    /** Legacy (before 0017): Moodle tokens now live in `moodle_connections` (lib/moodle/access); always null. */
    encMoodleToken: text("enc_moodle_token"),
    /** Microsoft Entra object id, bound at the first Microsoft sign-in and never overwritten. */
    msOid: text("ms_oid"),
    /**
     * S26b: the email is vouched for (Microsoft's tenant-pinned directory, or the invite's admin-typed email), so an
     * imported sheet row under it is this user's. A Moodle profile email is editable by its owner: not vouched. Every
     * account that existed before 0025 is vouched (they were matched by email in v0.14). Set explicitly at sign-up.
     */
    emailVouched: integer("email_vouched", { mode: "boolean" }).notNull().default(false),
    /** When the user (last) became an admin; seniority for admin governance. Null for graders. */
    adminSince: timestamp("admin_since"),
    /** Opted out of grading-reminder emails (governance mails are mandatory for admins and ignore this). */
    remindersOptOut: integer("reminders_opt_out", { mode: "boolean" }).notNull().default(false),
    /** Which needed Moodle web-service functions the user's token can call (refreshed at login). */
    moodleCapabilities: text("moodle_capabilities", { mode: "json" }).$type<MoodleCapabilities>(),
    /** App text size preset (s|m|l), saved per user so it follows the account (lib/db/appearance). */
    textSize: text("text_size", { enum: ["s", "m", "l"] }).notNull().default("m"),
    /** Code/file viewer zoom in percent (90–160), separate from the text size. Both columns carry a CHECK (0020). */
    codeZoom: integer("code_zoom").notNull().default(100),
    createdAt: timestamp("created_at").notNull(),
    lastLoginAt: timestamp("last_login_at"),
  },
  (t) => [
    uniqueIndex("users_email_unique").on(sql`lower(${t.email})`),
    uniqueIndex("users_grader_code_unique").on(sql`lower(${t.graderCode})`),
    uniqueIndex("users_moodle_user_id_unique").on(t.moodleUserId),
    uniqueIndex("users_ms_oid_unique").on(t.msOid),
  ],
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
    /** How the user signed in: microsoft, uniid (relay password), manual (token link), dev, or password (S33). */
    authMethod: text("auth_method", { enum: AUTH_METHODS }),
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
    pendingGraderId: integer("pending_grader_id").references((): AnySQLiteColumn => pendingGraders.id),
    /** S33: which sign-in instructions the invite went out with: null = the old Uni-ID wording, 2 = email + password. */
    instructions: integer("instructions"),
  },
  (t) => [uniqueIndex("invites_token_hash_unique").on(t.tokenHash)],
);

export const REVIEW_STATUSES = ["submitted", "returned", "approved"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
/**
 * S51: the reviewer's call on a grade made with an older sheet version than the task's assigned one. `accepted` keeps
 * it on its own version (it publishes like any approved grade); `regrade` returned it so the grader regrades it with
 * the assigned version.
 */
export const OLDER_SHEET_DECISIONS = ["accepted", "regrade"] as const;
export type OlderSheetDecision = (typeof OLDER_SHEET_DECISIONS)[number];

export const COURSE_STATUSES = ["active", "archived"] as const;
export type CourseStatus = (typeof COURSE_STATUSES)[number];

export const courses = sqliteTable(
  "courses",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    moodleCourseId: integer("moodle_course_id").notNull(),
    name: text("name").notNull(),
    term: text("term"),
    status: text("status", { enum: COURSE_STATUSES }).notNull().default("active"),
    createdBy: integer("created_by").references(() => users.id),
    /**
     * The admin the first admin chose to review this course's grades before publishing. Only a hint: the effective
     * reviewer is this user while they are an active admin, else the first (most senior) active admin.
     */
    reviewerUserId: integer("reviewer_user_id").references((): AnySQLiteColumn => users.id),
    /** When the first admin chose them; a chosen user counts only while their `adminSince` is not later (a re-promoted admin was not chosen again). */
    reviewerChosenAt: timestamp("reviewer_chosen_at"),
    /** S37: hand out new submissions to graders without an admin (Admin → Settings); off = fully manual, with reminders. */
    autoDistribute: integer("auto_distribute", { mode: "boolean" }).notNull().default(false),
    /** S46: Publish holds students with no attended TA meeting for the task (set on Review → Publish). */
    publishRequiresMeeting: integer("publish_requires_meeting", { mode: "boolean" }).notNull().default(false),
    /** S46: with the switch on, an attended meeting rated below this (0–10) is held too; null: any rating. */
    publishMinMeetingScore: integer("publish_min_meeting_score"),
    createdAt: timestamp("created_at").notNull(),
    lastSyncedAt: timestamp("last_synced_at"),
    archivedAt: timestamp("archived_at"), // S13: when it was archived (retention counts from here)
    endsAt: timestamp("ends_at"), // S13: Moodle's course end date, if Moodle has one
  },
  (t) => [uniqueIndex("courses_moodle_course_id_unique").on(t.moodleCourseId)],
);

export const CODE_SOURCES = ["moodle", "excel", "package", "manual"] as const;
export type CodeSource = (typeof CODE_SOURCES)[number];

export const students = sqliteTable(
  "students",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    moodleUserId: integer("moodle_user_id"),
    fullName: text("full_name").notNull(),
    /** Given / family name as Moodle reports them (the Excel layout has separate Eesnimi / Perekonnanimi columns). */
    firstName: text("first_name"),
    lastName: text("last_name"),
    email: text("email"),
    code: text("code"),
    codeSource: text("code_source", { enum: CODE_SOURCES }),
    /** Human-readable note when two code sources disagree (or a code is already taken); null when consistent. */
    codeConflict: text("code_conflict"),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("students_moodle_user_id_unique").on(t.moodleUserId),
    uniqueIndex("students_code_unique").on(t.code),
  ],
);

/** Enrolment of a student in a course (a student can be enrolled in several courses). */
export const courseStudents = sqliteTable(
  "course_students",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id),
    enrolledAt: timestamp("enrolled_at").notNull(),
    /** S45: the Moodle role shortnames at the last sync; Meetings lists only students with no other role. */
    moodleRoles: text("moodle_roles", { mode: "json" }).$type<string[]>(),
  },
  (t) => [
    uniqueIndex("course_students_unique").on(t.courseId, t.studentId),
    index("course_students_student_idx").on(t.studentId),
  ],
);

export const tasks = sqliteTable(
  "tasks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /**
     * Owning course; every task belongs to exactly one course. Null only for rows that predate migration 0003 —
     * `openDb` refuses to start on such a database (see `assertNoLegacyTasks`).
     */
    courseId: integer("course_id").references(() => courses.id),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    moodleCmid: integer("moodle_cmid"),
    assignId: integer("assign_id"),
    formUrl: text("form_url"),
    responsesSheetId: text("responses_sheet_id"),
    specId: text("spec_id"),
    /** S41: the reference-solution files the AI compares with (paths in the course's repository); null = matched automatically. */
    referencePaths: text("reference_paths", { mode: "json" }).$type<string[]>(),
    weights: text("weights", { mode: "json" }).$type<Record<string, number>>(),
    dueAt: timestamp("due_at"),
    cutoffAt: timestamp("cutoff_at"),
    /**
     * S52: the Moodle assignment's maximum grade (points), read at sync; null for a scale, an ungraded assignment or a
     * task not synced since. A final score (sheet + adjustments) never goes above it: bonus points fill lost points only.
     */
    maxGrade: real("max_grade"),
    sortOrder: integer("sort_order").notNull().default(0),
    /** Last successful Moodle submission sync for this task (drives the 5-minute staleness rule). */
    syncedAt: timestamp("synced_at"),
    /** Set when the assignment vanished from Moodle; such tasks drop out of staleness, queues and distribution. */
    removedAt: timestamp("removed_at"),
    /** S20: grade-by date (end of that Tallinn day); null = the Tallinn day 7 days after the due date (lib/notify/grade-by). */
    gradeByAt: timestamp("grade_by_at"),
    /** S38: when automatic distribution evened out the unopened students after the deadline (re-armed if the deadline moves later). */
    autoEvenedAt: timestamp("auto_evened_at"),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("tasks_course_slug_unique").on(t.courseId, t.slug),
    index("tasks_course_idx").on(t.courseId),
  ],
);

export const SUBMISSION_STATUSES = ["new", "draft", "submitted", "reopened"] as const;

export type SubmissionFile = {
  name: string;
  size: number;
  url?: string;
  mime?: string;
  /** Unix seconds, as reported by Moodle; part of the version hash. */
  timemodified?: number;
};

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
    /** S52: the online-text part holds text; null = not known (synced before S52). */
    hasText: integer("has_text", { mode: "boolean" }),
    /** True while the parent task is removed from Moodle: the row is kept for history but not actionable. */
    stale: integer("stale", { mode: "boolean" }).notNull().default(false),
    syncedAt: timestamp("synced_at"),
    filesPurgedAt: timestamp("files_purged_at"), // S13: cached files removed by retention (re-downloaded on open)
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
    /** First time the grader opened the review workspace for this student (drives "avg time" and "in progress"). */
    openedAt: timestamp("opened_at"),
    /** S38: placed by automatic distribution (only these may be evened out at the deadline, and only while unopened). */
    automatic: integer("automatic", { mode: "boolean" }).notNull().default(false),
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
    /** Rubric version the grade was given with (native sheets); null for legacy form-only grades. */
    rubricVersionId: integer("rubric_version_id").references((): AnySQLiteColumn => rubricVersions.id),
    /** The checker's suggestion per row key (what "auto said"), kept to measure checker agreement. */
    autoAnswers: text("auto_answers", { mode: "json" }).$type<Record<string, string>>(),
    /** The analysis run the auto answers came from. */
    analysisRunId: integer("analysis_run_id").references((): AnySQLiteColumn => analysisRuns.id),
    /** Optional append to the task's Google responses sheet: none (toggle off) · pending · appended · failed. */
    sheetStatus: text("sheet_status", { enum: ["none", "pending", "sending", "appended", "failed", "unknown", "skipped_safe_mode"] }).notNull().default("none"),
    sheetError: text("sheet_error"),
    sheetAttempts: integer("sheet_attempts").notNull().default(0),
    sheetRow: integer("sheet_row"),
    isCurrent: integer("is_current", { mode: "boolean" }).notNull().default(true),
    /** The grade this one replaced when it was saved (a resubmission); lets Go live restore exactly that grade. */
    supersededGradeId: integer("superseded_grade_id").references((): AnySQLiteColumn => grades.id),
    /** Admin review (S9): a grader's Submit sets `submitted`; the reviewer approves it or returns it with a note. */
    reviewStatus: text("review_status", { enum: REVIEW_STATUSES }).notNull().default("submitted"),
    reviewedBy: integer("reviewed_by").references(() => users.id),
    reviewedAt: timestamp("reviewed_at"),
    /** The return note, or — for an "Edit and approve" — the summary of what the reviewer changed. */
    reviewNote: text("review_note"),
    /** The final score and the student-comment hash at the last approval; a later difference = "changed after approval". */
    approvedFinal: real("approved_final"),
    approvedCommentHash: text("approved_comment_hash"),
    /** Hash of the full student-visible text at approval (comment + every adjustment and override reason). */
    approvedFeedbackHash: text("approved_feedback_hash"),
    /** Set when the reviewer saved this version through "Edit and approve" (the grader stays `graderId`). */
    editedBy: integer("edited_by").references(() => users.id),
    /** S51: see `OLDER_SHEET_DECISIONS`; null while no decision was needed or made. */
    olderSheet: text("older_sheet", { enum: OLDER_SHEET_DECISIONS }),
    /** Saved while safe mode was on: never published to Moodle in live mode, never appended to a real sheet. */
    isTest: integer("is_test", { mode: "boolean" }).notNull().default(false),
    /** Soft delete (Go live → discard test grades); a discarded grade is also no longer current. */
    discardedAt: timestamp("discarded_at"),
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

/** Done flag / comment carried over from the course's grading spreadsheet (source of the Excel export). */
export const gradingMarks = sqliteTable(
  "grading_marks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id),
    done: integer("done", { mode: "boolean" }).notNull().default(false),
    comments: text("comments"),
    /** S19: the workbook's "HW submitted" and Overview Yes/No (null = blank or not imported). */
    hwSubmitted: integer("hw_submitted", { mode: "boolean" }),
    overviewDone: integer("overview_done", { mode: "boolean" }),
    source: text("source", { enum: ["excel", "manual"] }).notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (t) => [uniqueIndex("grading_marks_task_student_unique").on(t.taskId, t.studentId)],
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
  (t) => [index("audit_log_at_idx").on(t.at), index("audit_log_actor_idx").on(t.actorId), index("audit_log_target_action_idx").on(t.target, t.action)],
);

export const REMOVAL_ACTIONS = ["remove", "demote"] as const;
export type RemovalAction = (typeof REMOVAL_ACTIONS)[number];
export const PROPOSAL_STATUSES = ["open", "passed", "rejected", "expired", "cancelled"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/** Admin governance (PLAN §3): removing or demoting an admin needs a vote of the other admins. */
export const adminRemovalProposals = sqliteTable(
  "admin_removal_proposals",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    targetId: integer("target_id")
      .notNull()
      .references(() => users.id),
    proposerId: integer("proposer_id")
      .notNull()
      .references(() => users.id),
    action: text("action", { enum: REMOVAL_ACTIONS }).notNull(),
    status: text("status", { enum: PROPOSAL_STATUSES }).notNull(),
    createdAt: timestamp("created_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    closedAt: timestamp("closed_at"),
  },
  (t) => [
    uniqueIndex("admin_removal_proposals_open_target_unique")
      .on(t.targetId)
      .where(sql`${t.status} = 'open'`),
    index("admin_removal_proposals_status_idx").on(t.status),
  ],
);

export const VOTES = ["yes", "no"] as const;
export type Vote = (typeof VOTES)[number];

export const adminRemovalVotes = sqliteTable(
  "admin_removal_votes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    proposalId: integer("proposal_id")
      .notNull()
      .references(() => adminRemovalProposals.id, { onDelete: "cascade" }),
    voterId: integer("voter_id")
      .notNull()
      .references(() => users.id),
    vote: text("vote", { enum: VOTES }).notNull(),
    at: timestamp("at").notNull(),
  },
  (t) => [uniqueIndex("admin_removal_votes_voter_unique").on(t.proposalId, t.voterId)],
);

/** Small admin-editable switches (e.g. the manual Moodle-token sign-in fallback). */
export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedBy: integer("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at").notNull(),
});

export const MEDIA_KINDS = ["image", "video"] as const;

/** Uploaded or imported rubric media. `id` is the sha256 of the content; the file is DATA_DIR/media/<id>.<ext>. */
export const media = sqliteTable("media", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: MEDIA_KINDS }).notNull(),
  mime: text("mime").notNull(),
  bytes: integer("bytes").notNull(),
  width: integer("width"),
  height: integer("height"),
  durationMs: integer("duration_ms"),
  /** The container did not state a duration (accepted ≤ 50 MB and flagged). */
  durationUnknown: integer("duration_unknown", { mode: "boolean" }).notNull().default(false),
  originalName: text("original_name").notNull(),
  uploadedBy: integer("uploaded_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull(),
});

export const RUBRIC_SOURCES = ["google_form", "native"] as const;
export const RUBRIC_STATUSES = ["draft", "published", "frozen"] as const;

export const rubrics = sqliteTable(
  "rubrics",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),
    taskId: integer("task_id").references(() => tasks.id),
    source: text("source", { enum: RUBRIC_SOURCES }).notNull(),
    /** Google form id for imports (re-import finds the rubric by it). */
    sourceRef: text("source_ref"),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (t) => [index("rubrics_task_idx").on(t.taskId), index("rubrics_source_ref_idx").on(t.sourceRef)],
);

/** Immutable-once-published JSON snapshots of a rubric (lib/rubrics/model.ts `Rubric`). */
export const rubricVersions = sqliteTable(
  "rubric_versions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    rubricId: integer("rubric_id")
      .notNull()
      .references(() => rubrics.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    status: text("status", { enum: RUBRIC_STATUSES }).notNull(),
    content: text("content", { mode: "json" }).$type<unknown>().notNull(),
    contentHash: text("content_hash").notNull(),
    /** Hash of the content as last imported from Google; differs from content_hash once an admin edits the draft. */
    importedHash: text("imported_hash"),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
    publishedBy: integer("published_by").references(() => users.id),
    publishedAt: timestamp("published_at"),
    frozenAt: timestamp("frozen_at"),
  },
  (t) => [uniqueIndex("rubric_versions_rubric_version_unique").on(t.rubricId, t.version)],
);

/** The rubric version a task is currently graded with. */
export const taskRubric = sqliteTable("task_rubric", {
  taskId: integer("task_id")
    .primaryKey()
    .references(() => tasks.id),
  rubricVersionId: integer("rubric_version_id")
    .notNull()
    .references(() => rubricVersions.id),
  assignedBy: integer("assigned_by").references(() => users.id),
  assignedAt: timestamp("assigned_at").notNull(),
});

/** A student a grader dropped from their list; stays in the admin's Unassigned pool until reassigned. */
export const allocationDrops = sqliteTable(
  "allocation_drops",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id),
    /** The grader who dropped the student. */
    graderId: integer("grader_id")
      .notNull()
      .references(() => users.id),
    reason: text("reason"),
    droppedAt: timestamp("dropped_at").notNull(),
    resolvedAt: timestamp("resolved_at"),
    resolvedBy: integer("resolved_by").references(() => users.id),
    /** Grader the student was reassigned to. */
    resolvedTo: integer("resolved_to").references(() => users.id),
  },
  (t) => [
    index("allocation_drops_task_idx").on(t.taskId),
    uniqueIndex("allocation_drops_open_unique")
      .on(t.taskId, t.studentId)
      .where(sql`${t.resolvedAt} is null`),
  ],
);

/** S38 `even_out`: automatic distribution moving unopened students to even the split out after the deadline. */
export const DISTRIBUTION_KINDS = ["distribute", "distribute_new", "rebalance", "even_out"] as const;
export type DistributionKind = (typeof DISTRIBUTION_KINDS)[number];

/** One applied Distribute / Distribute new / Rebalance; `extraGraderIds` got the +1 of the remainder. */
export const distributionRuns = sqliteTable(
  "distribution_runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id),
    kind: text("kind", { enum: DISTRIBUTION_KINDS }).notNull(),
    counts: text("counts", { mode: "json" }).$type<Record<string, number>>().notNull(),
    extraGraderIds: text("extra_grader_ids", { mode: "json" }).$type<number[]>().notNull(),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    /** S37: made by automatic distribution (`created_by` is then the first admin, on whose authority it runs). */
    automatic: integer("automatic", { mode: "boolean" }).notNull().default(false),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [index("distribution_runs_task_idx").on(t.taskId)],
);

export const ADJUSTMENT_KINDS = ["manual", "late_penalty"] as const;
export type AdjustmentKind = (typeof ADJUSTMENT_KINDS)[number];

/** ± points on a student's task result (bonus, penalty), always with a reason. Survives re-saves of the grade. */
export const gradeAdjustments = sqliteTable(
  "grade_adjustments",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id),
    kind: text("kind", { enum: ADJUSTMENT_KINDS }).notNull(),
    points: real("points").notNull(),
    reason: text("reason").notNull(),
    /** Null for system adjustments (automatic late penalty). */
    createdBy: integer("created_by").references(() => users.id),
    /** Entered while safe mode was on: ignored once the app is live, soft-deleted by Go live. */
    isTest: integer("is_test", { mode: "boolean" }).notNull().default(false),
    /**
     * Test "tombstone": a safe-mode removal of the real adjustment with this id. It only hides that adjustment while
     * safe mode is on (the real row stays untouched) and is ignored — and soft-deleted by Go live — otherwise.
     */
    tombstoneOf: integer("tombstone_of"),
    createdAt: timestamp("created_at").notNull(),
    removedAt: timestamp("removed_at"),
    removedBy: integer("removed_by").references(() => users.id),
  },
  (t) => [index("grade_adjustments_task_student_idx").on(t.taskId, t.studentId)],
);

/** Exceptional final-score override (replaces rubric score + adjustments); one active per task × student. */
export const scoreOverrides = sqliteTable(
  "score_overrides",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id),
    value: real("value").notNull(),
    reason: text("reason").notNull(),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    /** Entered while safe mode was on: ignored once the app is live, soft-deleted by Go live. */
    isTest: integer("is_test", { mode: "boolean" }).notNull().default(false),
    /** A safe-mode "clear": while safe mode is on the student has no override, whatever real override exists. */
    isTombstone: integer("is_tombstone", { mode: "boolean" }).notNull().default(false),
    createdAt: timestamp("created_at").notNull(),
    clearedAt: timestamp("cleared_at"),
    clearedBy: integer("cleared_by").references(() => users.id),
  },
  (t) => [
    // one active real override and one active test override per task × student (a test one shadows the real one)
    uniqueIndex("score_overrides_active_unique")
      .on(t.taskId, t.studentId, t.isTest)
      .where(sql`${t.clearedAt} is null`),
  ],
);

export interface LatePenaltyConfig {
  enabled: boolean;
  /** Points removed per started day late (positive number). */
  pointsPerDay: number;
  /** Maximum total penalty (positive number); null = no cap. */
  cap: number | null;
  graceMinutes: number;
}

/** Per-task grading settings owned by S4 (late penalty, similarity thresholds, sheet output). */
export const taskSettings = sqliteTable("task_settings", {
  taskId: integer("task_id")
    .primaryKey()
    .references(() => tasks.id),
  latePenalty: text("late_penalty", { mode: "json" }).$type<LatePenaltyConfig>(),
  /** Final scores may go below 0 only when this is set. */
  allowNegative: integer("allow_negative", { mode: "boolean" }).notNull().default(false),
  similarityFlag: real("similarity_flag").notNull().default(0.5),
  similarityStrong: real("similarity_strong").notNull().default(0.8),
  /** Append saved grades to the task's Google responses sheet (legacy output). */
  appendToSheet: integer("append_to_sheet", { mode: "boolean" }).notNull().default(false),
  updatedBy: integer("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at").notNull(),
});

/** Server-side autosave of a grader's unfinished grading sheet (one per task × student × grader). */
export const gradeDrafts = sqliteTable(
  "grade_drafts",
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
    answers: text("answers", { mode: "json" }).$type<Record<string, string | string[]>>().notNull(),
    commentStudent: text("comment_student"),
    commentTeachers: text("comment_teachers"),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (t) => [uniqueIndex("grade_drafts_unique").on(t.taskId, t.studentId, t.graderId)],
);

export const MAIL_STATUSES = ["queued", "sending", "sent", "failed", "suppressed"] as const;
export type MailStatus = (typeof MAIL_STATUSES)[number];

/**
 * Outgoing email (S5). The template payload is stored AES-GCM encrypted (it can hold a one-time invite link) and
 * wiped once the mail is sent; `status` stays `queued` between retries and becomes `failed` after the last attempt.
 * A pass claims a row (`sending`, claim time in `nextAttemptAt`) before it sends, so a row suppressed meanwhile is skipped.
 */
export const mailOutbox = sqliteTable(
  "mail_outbox",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    toAddress: text("to_address").notNull(),
    template: text("template").notNull(),
    /** Encrypted JSON of the template data; "" once sent. */
    payload: text("payload").notNull(),
    status: text("status", { enum: MAIL_STATUSES }).notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at"),
    sentAt: timestamp("sent_at"),
    createdBy: integer("created_by").references(() => users.id),
    /** Idempotence key for notifications (e.g. "governance.decided:12"); null for one-off mails. */
    dedupeKey: text("dedupe_key"),
    /** "smtp" or "dev" (captured, not delivered). */
    transport: text("transport"),
    /** The rendered message kept for dev-transport captures and for mails suppressed by safe mode (invite tokens redacted there). Null for smtp. */
    devMessage: text("dev_message"),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [
    index("mail_outbox_status_idx").on(t.status, t.nextAttemptAt),
    uniqueIndex("mail_outbox_dedupe_unique").on(t.dedupeKey),
  ],
);

export const PUBLISH_STATUSES = ["sending", "sent", "failed", "dry_run"] as const;
export type PublishStatus = (typeof PUBLISH_STATUSES)[number];

/** One attempt to publish a student's final score to Moodle (or, in safe mode, the dry run of it). */
export const publishLog = sqliteTable(
  "publish_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** All rows written by one Apply / Dry run click. */
    runId: text("run_id").notNull(),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id),
    gradeId: integer("grade_id").references(() => grades.id),
    actorId: integer("actor_id")
      .notNull()
      .references(() => users.id),
    status: text("status", { enum: PUBLISH_STATUSES }).notNull(),
    dryRun: integer("dry_run", { mode: "boolean" }).notNull().default(false),
    /** The final score and feedback comment that were (or would have been) sent. */
    score: real("score").notNull(),
    feedback: text("feedback").notNull().default(""),
    feedbackHash: text("feedback_hash").notNull(),
    error: text("error"),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [index("publish_log_task_student_idx").on(t.taskId, t.studentId), index("publish_log_run_idx").on(t.runId)],
);

export type User = typeof users.$inferSelect;
export type MailOutboxRow = typeof mailOutbox.$inferSelect;
export type Invite = typeof invites.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type Course = typeof courses.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type Student = typeof students.$inferSelect;
export type Submission = typeof submissions.$inferSelect;
export type Allocation = typeof allocations.$inferSelect;
export type Grade = typeof grades.$inferSelect;
export type AllocationDrop = typeof allocationDrops.$inferSelect;
export type GradeAdjustment = typeof gradeAdjustments.$inferSelect;
export type ScoreOverride = typeof scoreOverrides.$inferSelect;
export type TaskSettings = typeof taskSettings.$inferSelect;
export type AdminRemovalProposal = typeof adminRemovalProposals.$inferSelect;
export type MediaRow = typeof media.$inferSelect;
export type RubricRow = typeof rubrics.$inferSelect;
export type RubricVersionRow = typeof rubricVersions.$inferSelect;

// Split-out tables: S14 Moodle connections (access), S19 outside grades (history), S20 notifications, S21 graders'
// AI keys and usage (ai), S13 cleanup runs (retention), S33 passwords and two-step (auth), S45 TA meetings.
export * from "./schema-access";
export * from "./schema-auth";
export * from "./schema-ai";
export * from "./schema-history";
export * from "./schema-meetings";
export * from "./schema-notify";
export * from "./schema-reference";
export * from "./schema-retention";
