import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeCourse, makeTask } from "@/lib/allocation/testing/synthetic";
import { CheckerClient, CheckerError } from "@/lib/checker-client/client";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, tasks } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { linkSpecsBySlug, resetSpecListCache } from "./spec-link";

describe("linking check specs by slug", () => {
  let db: Db;
  let calls: number;
  const checker = (ids: string[] | Error) => ({
    tasks: async () => {
      calls++;
      if (ids instanceof Error) throw ids;
      return ids;
    },
  });
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    calls = 0;
    resetSpecListCache();
  });

  it("fills only empty spec ids whose slug the checker lists, and audits each change", async () => {
    const c = makeCourse(db, 1);
    const t1 = makeTask(db, c.id, "Task 1", 1, null);
    const t2 = makeTask(db, c.id, "Task 2", 2, null);
    const t4 = makeTask(db, c.id, "Task 4", 4, null);
    db.update(tasks).set({ specId: "task-1-custom" }).where(eq(tasks.id, t1.id)).run();
    expect(await linkSpecsBySlug(db, checker(["task-1", "task-2", "task-3.1"]))).toEqual([{ taskId: t2.id, specId: "task-2" }]);
    const byId = new Map(db.select().from(tasks).all().map((t) => [t.id, t.specId]));
    expect(byId.get(t1.id)).toBe("task-1-custom");
    expect(byId.get(t2.id)).toBe("task-2");
    expect(byId.get(t4.id)).toBeNull();
    expect(db.select().from(auditLog).all().map((a) => [a.action, a.target, a.meta])).toEqual([["task.spec_autolink", `task:${t2.id}`, { specId: "task-2" }]]);
  });

  it("is a no-op without asking the checker once nothing is left to link, and is quiet when the checker is down", async () => {
    const c = makeCourse(db, 1);
    const t = makeTask(db, c.id, "Task 2", 2, null);
    expect(await linkSpecsBySlug(db, checker(new CheckerError("The checker is not reachable")))).toEqual([]);
    expect(db.select().from(tasks).where(eq(tasks.id, t.id)).get()?.specId).toBeNull();
    await linkSpecsBySlug(db, checker(["task-2"]));
    calls = 0;
    expect(await linkSpecsBySlug(db, checker(["task-2"]))).toEqual([]);
    expect(calls).toBe(0);
    expect(db.select().from(auditLog).all()).toHaveLength(1);
  });

  it("can be limited to some tasks, and can reuse the checker's list for a while", async () => {
    const c = makeCourse(db, 1);
    const t2 = makeTask(db, c.id, "Task 2", 2, null);
    const t3 = makeTask(db, c.id, "Task 3.1", 3, null);
    expect(await linkSpecsBySlug(db, checker(["task-2", "task-3.1"]), { taskIds: [t2.id] })).toEqual([{ taskId: t2.id, specId: "task-2" }]);
    expect(db.select().from(tasks).where(eq(tasks.id, t3.id)).get()?.specId).toBeNull();
    const t4 = makeTask(db, c.id, "Task 4", 4, null);
    calls = 0;
    const at = new Date("2026-10-03T10:00:00Z");
    await linkSpecsBySlug(db, checker(["task-2"]), { taskIds: [t4.id], cacheMs: 60_000 }, at);
    await linkSpecsBySlug(db, checker(["task-2"]), { taskIds: [t4.id], cacheMs: 60_000 }, new Date(at.getTime() + 30_000));
    expect(calls).toBe(1);
    await linkSpecsBySlug(db, checker(["task-2"]), { taskIds: [t4.id], cacheMs: 60_000 }, new Date(at.getTime() + 61_000));
    expect(calls).toBe(2);
  });

  it("remembers a checker that is down for 30 s when asked to cache (no 1.5 s wait on every open)", async () => {
    const c = makeCourse(db, 1);
    makeTask(db, c.id, "Task 2", 2, null);
    const down = checker(new CheckerError("The checker is not reachable"));
    const at = new Date("2026-10-03T11:00:00Z");
    calls = 0;
    await linkSpecsBySlug(db, down, { cacheMs: 60_000 }, at);
    await linkSpecsBySlug(db, down, { cacheMs: 60_000 }, new Date(at.getTime() + 20_000));
    expect(calls).toBe(1);
    // after 30 s it asks again, and a checker that is back links the task
    expect(await linkSpecsBySlug(db, checker(["task-2"]), { cacheMs: 60_000 }, new Date(at.getTime() + 31_000))).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it("a clock that steps back does not stretch the cached list or the outage window", async () => {
    const c = makeCourse(db, 1);
    makeTask(db, c.id, "Task 2", 2, null);
    const at = new Date("2026-10-03T12:00:00Z");
    await linkSpecsBySlug(db, checker(new CheckerError("down")), { cacheMs: 60_000 }, at);
    expect(calls).toBe(1);
    // 10 s earlier (NTP step): asked again rather than trusted
    expect(await linkSpecsBySlug(db, checker(["task-2"]), { cacheMs: 60_000 }, new Date(at.getTime() - 10_000))).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it("leaves tasks of archived courses alone", async () => {
    const archived = makeCourse(db, 2);
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, archived.id)).run();
    const t = makeTask(db, archived.id, "Task 2", 2, null);
    expect(await linkSpecsBySlug(db, checker(["task-2"]))).toEqual([]);
    expect(calls).toBe(0);
    expect(db.select().from(tasks).where(eq(tasks.id, t.id)).get()?.specId).toBeNull();
  });

  it("CheckerClient.tasks() reads GET /tasks", async () => {
    const seen: string[] = [];
    const client = new CheckerClient({
      baseUrl: "http://checker.test/",
      fetch: async (url, init) => (seen.push(`${init?.method ?? "GET"} ${url}`), Response.json([{ task_id: "task-1", title: "T1" }, { task_id: "task-2" }, { nope: 1 }])),
    });
    expect(await client.tasks()).toEqual(["task-1", "task-2"]);
    expect(seen).toEqual(["GET http://checker.test/tasks"]);
    const down = new CheckerClient({ baseUrl: "http://checker.test", fetch: async () => Promise.reject(new Error("ECONNREFUSED")) });
    await expect(down.tasks()).rejects.toThrow(CheckerError);
    const odd = new CheckerClient({ baseUrl: "http://checker.test", fetch: async () => new Response("nope", { status: 500 }) });
    await expect(odd.tasks()).rejects.toThrow(CheckerError);
  });
});
