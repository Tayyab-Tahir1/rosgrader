import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "./schema";

export type Db = BetterSQLite3Database<typeof schema>;

const MIGRATIONS_DIR = path.join(process.cwd(), "drizzle");

/** Open (creating if needed) a SQLite database, enable WAL + foreign keys, and apply migrations. */
export function openDb(file: string): Db {
  if (file !== ":memory:") {
    mkdirSync(path.dirname(file), { recursive: true });
  }
  const sqlite = new Database(file);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: MIGRATIONS_DIR });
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
