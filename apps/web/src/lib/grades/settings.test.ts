import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeCourse, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, tasks } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { parseFormUrl, parseSheetId, taskSettingsOf, updateTaskMapping, updateTaskSettings } from "./settings";

const actor = (u: { id: number; role: "admin" | "grader" }) => ({ id: u.id, role: u.role });
const SHEET = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";

describe("task settings", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("defaults: late penalty off, similarity 0.5 / 0.8, no sheet append", () => {
    expect(taskSettingsOf(db, 1)).toEqual({
      latePenalty: { enabled: false, pointsPerDay: 1, cap: null, graceMinutes: 0 },
      allowNegative: false,
      similarity: { flag: 0.5, strong: 0.8 },
      appendToSheet: false,
    });
  });

  it("maps a task to form, sheet (id or link) and spec; audited", () => {
    const admin = makeUser(db, "admin", "A", "a@example.test");
    const t = makeTask(db, makeCourse(db, 1).id, "Task 2", 2, null);
    updateTaskMapping(db, actor(admin), t.id, {
      formUrl: "https://docs.google.com/forms/d/e/1FAIpQLSf/viewform",
      responsesSheetId: `https://docs.google.com/spreadsheets/d/${SHEET}/edit#gid=0`,
      specId: "task-2",
    });
    expect(db.select().from(tasks).where(eq(tasks.id, t.id)).get()).toMatchObject({ responsesSheetId: SHEET, specId: "task-2" });
    expect(db.select().from(auditLog).where(eq(auditLog.action, "task.mapping")).all()).toHaveLength(1);
  });

  it("refuses non-Google links, junk sheet ids, graders and archived courses", () => {
    expect(() => parseFormUrl("https://evil.example/forms/x")).toThrow(DomainError);
    expect(() => parseFormUrl("javascript:alert(1)")).toThrow(DomainError);
    expect(() => parseSheetId("../../etc")).toThrow(DomainError);
    expect(parseSheetId("")).toBeNull();
    const admin = makeUser(db, "admin", "A", "a@example.test");
    const g = makeUser(db, "grader", "G", "g@example.test");
    const t = makeTask(db, makeCourse(db, 1).id, "Task 2", 2, null);
    expect(() => updateTaskSettings(db, actor(g), t.id, { appendToSheet: true })).toThrow(AccessDeniedError);
    expect(() => updateTaskSettings(db, actor(admin), t.id, { similarity: { flag: 0.9, strong: 0.8 } })).toThrow(/threshold/);
    db.update(courses).set({ status: "archived" }).run();
    expect(() => updateTaskSettings(db, actor(admin), t.id, { appendToSheet: true })).toThrow(/archived/);
  });

  it("partial updates keep the other settings", () => {
    const admin = makeUser(db, "admin", "A", "a@example.test");
    const t = makeTask(db, makeCourse(db, 1).id, "Task 2", 2, null);
    updateTaskSettings(db, actor(admin), t.id, { similarity: { flag: 0.6, strong: 0.9 } });
    updateTaskSettings(db, actor(admin), t.id, { latePenalty: { enabled: true, pointsPerDay: 1, cap: 3, graceMinutes: 15 } });
    expect(taskSettingsOf(db, t.id)).toMatchObject({ similarity: { flag: 0.6, strong: 0.9 }, latePenalty: { enabled: true, cap: 3 } });
  });
});
