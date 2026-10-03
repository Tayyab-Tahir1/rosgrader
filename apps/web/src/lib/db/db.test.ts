import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "./db";
import { allocations, grades, students, tasks, users } from "./schema";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "rg-db-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function seed(db: ReturnType<typeof openDb>) {
  const now = new Date();
  const [grader] = db
    .insert(users)
    .values({ role: "grader", email: "grader.alpha@example.test", fullName: "Grader Alpha", username: "gralpha", createdAt: now })
    .returning()
    .all();
  const [task] = db.insert(tasks).values({ slug: "task-2", title: "Task 2", sortOrder: 2, createdAt: now }).returning().all();
  const [student] = db
    .insert(students)
    .values({ fullName: "Student 01", code: "900001", codeSource: "excel", createdAt: now })
    .returning()
    .all();
  return { grader, task, student, now };
}

/** Another process takes the write lock on `file` and keeps it for `ms`; resolves once it holds it. */
function holdWriteLock(file: string, ms: number): Promise<void> {
  const script = `const D = require("better-sqlite3"); const d = new D(${JSON.stringify(file)}); d.exec("begin immediate; insert into app_settings (key, value, updated_at) values ('lock.probe', '1', 0)"); console.log("held"); setTimeout(() => { d.exec("rollback"); process.exit(0); }, ${ms});`;
  const child = spawn(process.execPath, ["-e", script], { cwd: process.cwd(), stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((resolve, reject) => {
    child.stdout.once("data", () => resolve());
    child.once("error", reject);
  });
}

describe("openDb and a writer in another process (the e2e tests write while the server writes)", () => {
  const write = (db: ReturnType<typeof openDb>) => db.run(sql`insert into app_settings (key, value, updated_at) values ('lock.test', '1', 0)`);

  it("waits busy_timeout for the lock: 5 s by default, longer when asked", () => {
    const file = path.join(tempDir(), "rosgrader.sqlite");
    expect(openDb(file).get<{ timeout: number }>(sql`PRAGMA busy_timeout`).timeout).toBe(5000);
    expect(openDb(file, { busyTimeoutMs: 30_000 }).get<{ timeout: number }>(sql`PRAGMA busy_timeout`).timeout).toBe(30_000);
    for (const bad of [Number.NaN, Infinity, -1]) expect(() => openDb(file, { busyTimeoutMs: bad })).toThrow(/Invalid busy timeout/);
  });

  it("opening an already-migrated, already-settled database takes no write lock (a writer elsewhere does not block it)", async () => {
    const file = path.join(tempDir(), "rosgrader.sqlite");
    openDb(file);
    await holdWriteLock(file, 1500);
    const t = Date.now();
    const db = openDb(file, { busyTimeoutMs: 200 });
    expect(Date.now() - t).toBeLessThan(1000);
    expect(db.get<{ n: number }>(sql`select count(*) n from app_settings`).n).toBeGreaterThan(0);
  });

  it("a write fails with “database is locked” when the lock outlasts busy_timeout, and succeeds when it does not", async () => {
    const file = path.join(tempDir(), "rosgrader.sqlite");
    openDb(file);
    await holdWriteLock(file, 1500);
    const short = openDb(file, { busyTimeoutMs: 300 });
    let failure: unknown = null;
    try {
      write(short);
    } catch (e) {
      failure = e;
    }
    // drizzle wraps the driver's error; the cause is SQLite's
    expect(String((failure as { cause?: unknown } | null)?.cause ?? failure)).toMatch(/database is locked/);
    write(openDb(file, { busyTimeoutMs: 10_000 }));
    expect(openDb(file).all(sql`select key from app_settings where key like 'lock.%'`)).toEqual([{ key: "lock.test" }]);
  });
});

describe("openDb", () => {
  it("creates the SQLite file under DATA_DIR with WAL and runs migrations", () => {
    const dir = tempDir();
    const db = openDb(path.join(dir, "rosgrader.sqlite"));
    const mode = db.get<{ journal_mode: string }>(sql`PRAGMA journal_mode`);
    expect(mode.journal_mode).toBe("wal");
    const names = db
      .all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .map((r) => r.name);
    for (const t of [
      "users", "ai_keys", "sessions", "invites", "students", "tasks", "submissions",
      "allocations", "grades", "analysis_runs", "audit_log",
    ]) {
      expect(names).toContain(t);
    }
  });

  it("enforces foreign keys", () => {
    const db = openDb(":memory:");
    expect(() =>
      db.insert(allocations).values({ taskId: 99, studentId: 99, graderId: 99, assignedAt: new Date() }).run(),
    ).toThrow(/FOREIGN KEY/);
  });

  it("keeps a single allocation per task and student", () => {
    const db = openDb(":memory:");
    const { grader, task, student, now } = seed(db);
    const row = { taskId: task.id, studentId: student.id, graderId: grader.id, assignedAt: now };
    db.insert(allocations).values(row).run();
    expect(() => db.insert(allocations).values(row).run()).toThrow(/UNIQUE/);
  });

  it("keeps a single current grade per task and student but allows history", () => {
    const db = openDb(":memory:");
    const { grader, task, student, now } = seed(db);
    const row = { taskId: task.id, studentId: student.id, graderId: grader.id, answers: {}, createdAt: now, updatedAt: now };
    db.insert(grades).values({ ...row, isCurrent: false }).run();
    db.insert(grades).values({ ...row, isCurrent: true }).run();
    expect(() => db.insert(grades).values({ ...row, isCurrent: true }).run()).toThrow(/UNIQUE/);
  });

  it("stores emails case-insensitively unique", () => {
    const db = openDb(":memory:");
    seed(db);
    expect(() =>
      db
        .insert(users)
        .values({ role: "grader", email: "GRADER.ALPHA@example.test", fullName: "Dup", username: "dup", createdAt: new Date() })
        .run(),
    ).toThrow(/UNIQUE/);
  });
});
