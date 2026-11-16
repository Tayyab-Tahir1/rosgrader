import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { isNull, sql } from "drizzle-orm";
import * as schema from "./schema";
import { tasks } from "./schema";
import { recoverStudentComments } from "@/lib/grades/comment-recovery";
import { settleLegacyApprovals } from "@/lib/review/legacy";

export type Db = BetterSQLite3Database<typeof schema>;

const MIGRATIONS_DIR = path.join(process.cwd(), "drizzle");

/**
 * Migration 0003 added `tasks.course_id` as a nullable column (SQLite cannot add a NOT NULL foreign key without a
 * table rebuild). No production database predates it, so instead of guessing a course we fail loudly at boot:
 * every task must belong to a course.
 */
export function assertNoLegacyTasks(db: Db): void {
  const [row] = db.select({ n: sql<number>`count(*)` }).from(tasks).where(isNull(tasks.courseId)).all();
  if (row && row.n > 0) {
    throw new Error(
      `Database has ${row.n} task(s) that have no course (created before multi-course support). ` +
        "Assign them to a course (UPDATE tasks SET course_id = <id>) or delete them, then restart.",
    );
  }
}

/**
 * Open (creating if needed) a SQLite database, enable WAL + foreign keys, and apply migrations. A write waits up to
 * `busyTimeoutMs` (default 5 s) for another connection's write lock before failing with "database is locked".
 */
export function openDb(file: string, opts: { busyTimeoutMs?: number } = {}): Db {
  if (file !== ":memory:") {
    mkdirSync(path.dirname(file), { recursive: true });
  }
  const sqlite = new Database(file);
  // first, so every statement below (the WAL switch and the migrations included) waits rather than fails
  const busy = opts.busyTimeoutMs ?? 5000;
  if (!Number.isFinite(busy) || busy < 0) throw new Error(`Invalid busy timeout: ${busy}`);
  sqlite.pragma(`busy_timeout = ${Math.trunc(busy)}`);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  assertNoLegacyTasks(db);
  settleLegacyApprovals(db);
  recoverStudentComments(db);
  return db;
}

export function dataDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.DATA_DIR || "./.data");
}

const globalForDb = globalThis as unknown as { rosgraderDb?: Db };

/** Process-wide database at `${DATA_DIR}/rosgrader.sqlite`, opened and migrated on first use. */
export function getDb(): Db {
  if (!globalForDb.rosgraderDb) {
    globalForDb.rosgraderDb = openDb(path.join(dataDir(), "rosgrader.sqlite"));
  }
  return globalForDb.rosgraderDb;
}
