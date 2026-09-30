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
