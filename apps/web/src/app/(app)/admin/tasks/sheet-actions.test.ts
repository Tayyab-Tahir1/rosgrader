import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, rubricVersions, tasks } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";

const m = vi.hoisted(() => ({
  db: null as Db | null,
  user: { id: 0, role: "grader" as "grader" | "admin" },
  fetchForm: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// requireAdmin redirects non-admins (Next throws to redirect); the real check is `role !== "admin"`.
vi.mock("@/lib/auth/server", () => ({
  requireAdmin: async () => {
    if (m.user.role !== "admin") throw new Error("NEXT_REDIRECT");
    return m.user;
  },
  actorOf: (u: { id: number; role: string }) => u,
}));
vi.mock("@/lib/db/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/db/db")>()), getDb: () => m.db }));
vi.mock("@/lib/rubrics/form-source", () => ({ formFetcher: () => m.fetchForm }));
vi.mock("@/lib/rubrics/forms-api", () => ({ formsAuthFromEnv: async () => null }));

const LINK = "https://docs.google.com/forms/d/e/1FAIpQLSsyntheticFormIdForTests000/viewform";

describe("sheet actions are admin-only", () => {
  let taskId: number;

  beforeEach(() => {
    testEnv();
    const db = memoryDb();
    m.db = db;
    m.fetchForm.mockReset();
    const grader = insertUser(db, "grader");
    m.user = { id: grader.id, role: "grader" };
    const courseId = db.insert(courses).values({ moodleCourseId: 1, name: "IAS0220 (synthetic)", createdAt: new Date() }).returning().get().id;
    taskId = db.insert(tasks).values({ courseId, slug: "task-2", title: "Task 2", formUrl: LINK, createdAt: new Date() }).returning().get().id;
  });

  it("refuses a grader before reading any form, with nothing written", async () => {
    const actions = await import("./sheet-actions");
    const fd = new FormData();
    fd.set("taskId", String(taskId));
    fd.set("formUrl", LINK);
    await expect(actions.loadSheetAction({}, fd)).rejects.toThrow("NEXT_REDIRECT");
    await expect(actions.loadSavedSheetAction(taskId)).rejects.toThrow("NEXT_REDIRECT");
    await expect(actions.updateFromLinkAction({}, fd)).rejects.toThrow("NEXT_REDIRECT");
    await expect(actions.putInUseAction(taskId, 1)).rejects.toThrow("NEXT_REDIRECT");
    expect(m.fetchForm).not.toHaveBeenCalled();
    expect(m.db!.select().from(rubricVersions).all()).toEqual([]);
    expect(m.db!.select().from(auditLog).all()).toEqual([]);
  });

  it("an admin's failed read is reported and audited as a load failure", async () => {
    const actions = await import("./sheet-actions");
    const { FormParseError } = await import("@/lib/google/form-parser");
    m.user = { id: insertUser(m.db!, "admin").id, role: "admin" };
    m.fetchForm.mockRejectedValue(new FormParseError("Form request failed with HTTP 404"));
    expect(await actions.loadSavedSheetAction(taskId)).toEqual({ ok: false, message: "Form request failed with HTTP 404" });
    expect(m.db!.select().from(auditLog).all().map((a) => a.action)).toEqual(["rubric.load_failed"]);
    expect(m.db!.select().from(rubricVersions).all()).toEqual([]);
  });
});
