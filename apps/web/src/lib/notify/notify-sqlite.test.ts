import { SqliteError } from "better-sqlite3";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reassignStudent } from "@/lib/allocation/board";
import { makeAllocation, makeCourse, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import type { Db } from "@/lib/db/db";
import { allocations, notifications } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";

/** A SQLite engine error while queueing the mail (disk full, I/O) must abort the whole action, never be swallowed. */
vi.mock("@/lib/mail/outbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mail/outbox")>()),
  enqueueMail: () => {
    throw new SqliteError("database or disk is full", "SQLITE_FULL");
  },
}));

const NOW = new Date("2026-10-05T09:00:00Z");
let db: Db;

beforeEach(() => {
  testEnv();
  db = memoryDb();
});

describe("notify — SQLite errors propagate", () => {
  it("a manual move whose mail cannot be written rolls back: no move, no notification rows", () => {
    const admin = makeUser(db, "admin", "Admin One", "admin1@example.test");
    const [g1, g2] = [makeUser(db, "grader", "Grader 1", "g1@example.test"), makeUser(db, "grader", "Grader 2", "g2@example.test")];
    const course = makeCourse(db, 37892);
    const task = makeTask(db, course.id, "Task 2: ROS nodes", 2, new Date(NOW.getTime() - 86_400_000));
    const [st] = makeStudents(db, course.id, 1, 0);
    makeSubmission(db, task.id, st.id);
    makeAllocation(db, task.id, st.id, g1.id);
    expect(() => reassignStudent(db, { id: admin.id, role: "admin" }, task.id, st.id, g2.id, {}, NOW)).toThrow(SqliteError);
    expect(db.select().from(allocations).where(and(eq(allocations.taskId, task.id), eq(allocations.studentId, st.id))).get()!.graderId).toBe(g1.id);
    expect(db.select().from(notifications).all()).toEqual([]);
  });
});
