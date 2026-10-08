import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { StoredAiRun } from "@/lib/ai/run-types";
import { students, tasks, users } from "./schema";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

/** A grader's own AI key per provider, encrypted (lib/ai/vault). */
export const aiKeys = sqliteTable(
  "ai_keys",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Preset id ("gemini", "groq", "openrouter", "openai") or "custom". */
    provider: text("provider").notNull(),
    encKey: text("enc_key").notNull(),
    label: text("label"),
    /** Only for the "custom" provider: the OpenAI-compatible base URL. */
    baseUrl: text("base_url"),
    /** The model this grader chose for the provider (null: the course default / the preset's default). */
    model: text("model"),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [index("ai_keys_user_idx").on(t.userId), uniqueIndex("ai_keys_user_provider_unique").on(t.userId, t.provider)],
);

/** One provider request made with a grader's own key (suggestions or a key test): the usage counter and rate limit. */
export const aiUsage = sqliteTable(
  "ai_usage",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    model: text("model"),
    kind: text("kind", { enum: ["suggest", "test"] }).notNull(),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    ok: integer("ok", { mode: "boolean" }).notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [index("ai_usage_user_idx").on(t.userId, t.createdAt)],
);

/**
 * S40: the latest AI run per task, student and grader. A grader's first open of a student runs it once; reopening
 * reuses it while the analysis it was based on is current (a new submission version, or a new analysis, asks again).
 */
export const aiRuns = sqliteTable(
  "ai_runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The analysis run whose evidence was sent (no foreign key: retention may remove old runs); 0 for a run on the files alone. */
    analysisRunId: integer("analysis_run_id").notNull(),
    /**
     * S41: what the run was made from — `analysis:<run id>` (a task with checks) or `files:<submission version>` (a task
     * without): a different value means a new analysis or a resubmission, so the next open asks again.
     */
    version: text("version").notNull().default(""),
    result: text("result", { mode: "json" }).$type<StoredAiRun>().notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [uniqueIndex("ai_runs_task_student_user_unique").on(t.taskId, t.studentId, t.userId), index("ai_runs_user_idx").on(t.userId)],
);
