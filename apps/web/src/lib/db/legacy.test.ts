import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertNoLegacyTasks, openDb } from "./db";
import { courses, tasks } from "./schema";

const file = () => path.join(mkdtempSync(path.join(tmpdir(), "rg-db-")), "rosgrader.sqlite");

describe("fix 10 — tasks without a course (pre-0003 data)", () => {
  it("refuses to open a database that still has course_id IS NULL tasks, with an actionable message", () => {
    const f = file();
    const first = openDb(f);
    first.insert(tasks).values({ slug: "task-1", title: "Task 1", createdAt: new Date() }).run(); // legacy row
    expect(() => openDb(f)).toThrow(/1 task\(s\) that have no course/);
    expect(() => openDb(f)).toThrow(/assign|delete|backfill/i);
  });

  it("opens fine once every task belongs to a course, and on fresh databases", () => {
    const f = file();
    const db = openDb(f);
    const course = db.insert(courses).values({ moodleCourseId: 1, name: "C", createdAt: new Date() }).returning().get();
    db.insert(tasks).values({ courseId: course.id, slug: "task-1", title: "Task 1", createdAt: new Date() }).run();
    expect(() => openDb(f)).not.toThrow();
    expect(() => assertNoLegacyTasks(openDb(":memory:"))).not.toThrow();
  });
});
