import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, sheetGradings, sheetSyncs } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { clearSheetGradings } from "./clear";
import { parseResponsesSheet } from "./parse";
import { applyResponses, planResponses, responsesFingerprint, UPLOAD_REF } from "./plan";
import { syntheticResponsesSheet } from "./testing/fixture";
import { responsesWorld } from "./testing/world";

describe("Clear imported gradings for this task", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
    const parsed = parseResponsesSheet(syntheticResponsesSheet());
    const source = { kind: "upload" as const, ref: UPLOAD_REF };
    for (const task of [w.t1, w.t2]) {
      applyResponses(db, w.admin, task.id, parsed, source, { fingerprint: responsesFingerprint(planResponses(db, w.admin, task.id, parsed, source)) });
    }
  });

  it("needs the task's title typed exactly; then removes that task's rows only, audited with the count", () => {
    expect(() => clearSheetGradings(db, w.admin, w.t1.id, "task 1")).toThrow(expect.objectContaining({ code: "confirmation_mismatch" }));
    expect(db.select().from(sheetGradings).where(eq(sheetGradings.taskId, w.t1.id)).all()).toHaveLength(4);
    db.insert(sheetSyncs).values({ taskId: w.t1.id, lastRunAt: w.now, ok: true, unmatched: [{ key: "k", row: 6, reason: "student", text: "x" }] }).run();
    expect(clearSheetGradings(db, w.admin, w.t1.id, " Task 1 ")).toEqual({ removed: 4 });
    expect(db.select().from(sheetSyncs).all()).toEqual([]);
    expect(db.select().from(sheetGradings).where(eq(sheetGradings.taskId, w.t1.id)).all()).toEqual([]);
    expect(db.select().from(sheetGradings).where(eq(sheetGradings.taskId, w.t2.id)).all()).toHaveLength(4);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "history.clear_responses")).get()).toMatchObject({
      actorId: w.admin.id,
      target: `task:${w.t1.id}`,
      meta: { removed: 4 },
    });
  });

  it("is admin-only and refused on an archived course", () => {
    expect(() => clearSheetGradings(db, { id: w.alpha.id, role: "grader" }, w.t1.id, "Task 1")).toThrow(AccessDeniedError);
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, w.courseId)).run();
    expect(() => clearSheetGradings(db, w.admin, w.t1.id, "Task 1")).toThrow(/archived/);
    expect(db.select().from(sheetGradings).all()).toHaveLength(8);
  });
});
