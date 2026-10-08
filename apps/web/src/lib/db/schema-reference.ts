import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { courses } from "./schema";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

/**
 * S41: where a course's reference (model) solutions come from — a public GitHub repository — and the state of the last
 * download. The AI reads the matching files to pick sheet options; graders don't see them.
 */
export const referenceSources = sqliteTable("reference_sources", {
  courseId: integer("course_id")
    .primaryKey()
    .references(() => courses.id, { onDelete: "cascade" }),
  /** https://github.com/<owner>/<repo>[/tree/<branch>]; empty = no reference for this course. */
  url: text("url").notNull(),
  /** The git tree the stored files came from: unchanged on a check means nothing to download. */
  treeSha: text("tree_sha"),
  /** When the stored files were last replaced. */
  fetchedAt: timestamp("fetched_at"),
  /** When the repository was last checked successfully. */
  checkedAt: timestamp("checked_at"),
  /** The last check's failure, if it failed; the earlier files stay in use and it is tried again an hour later. */
  error: text("error"),
  failedAt: timestamp("failed_at"),
  fileCount: integer("file_count").notNull().default(0),
  /** Files left out of the last download by the size caps. */
  skipped: integer("skipped").notNull().default(0),
  /** S42: a read-only GitHub access token for a private repository, encrypted (lib/crypto); null: public. */
  tokenEnc: text("token_enc"),
});

/** S41: the reference repository's text files, as last downloaded. */
export const referenceFiles = sqliteTable(
  "reference_files",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    text: text("text").notNull(),
  },
  (t) => [uniqueIndex("reference_files_course_path_unique").on(t.courseId, t.path)],
);
