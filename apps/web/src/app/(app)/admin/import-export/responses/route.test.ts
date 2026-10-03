import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { courses, sheetGradings, tasks } from "@/lib/db/schema";
import { syntheticResponsesXlsx } from "@/lib/history/responses/testing/xlsx";
import { responsesWorld } from "@/lib/history/responses/testing/world";
import { memoryDb, testEnv } from "@/test/helpers";

const m = vi.hoisted(() => ({ db: null as Db | null, admin: null as { id: number; role: "admin" } | null, course: null as { id: number } | null }));
vi.mock("@/lib/db/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/db/db")>()), getDb: () => m.db }));
vi.mock("@/lib/auth/server", () => ({ actorOf: (u: { id: number; role: "admin" }) => ({ id: u.id, role: u.role }) }));
vi.mock("../../../_lib/admin-route", () => ({ adminFromRequest: async () => ({ admin: m.admin }) }));
vi.mock("../../../_lib/context", () => ({ currentCourse: async () => m.course }));

const { POST } = await import("./route");

let w: ReturnType<typeof responsesWorld>;

function post(file: Blob, fields: Record<string, string>): Promise<Response> {
  const body = new FormData();
  body.set("file", new File([file], "Task 1 responses.xlsx"));
  body.set("taskId", String(w.t1.id));
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return POST(new Request("http://localhost/admin/import-export/responses", { method: "POST", body }));
}

beforeEach(() => {
  testEnv();
  m.db = memoryDb();
  w = responsesWorld(m.db);
  m.admin = { id: w.admin.id, role: "admin" };
  m.course = { id: w.courseId };
});

describe("POST /admin/import-export/responses", () => {
  it("dry run: counts, samples and a fingerprint; nothing written", async () => {
    const res = await post(new Blob([await syntheticResponsesXlsx()]), { mode: "dry-run" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ mode: "dry-run", counts: { matched: 4, unmatchedStudent: 1, duplicates: 1, noGrade: 1 }, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(body.entries).toBeUndefined();
    expect(m.db!.select().from(sheetGradings).all()).toEqual([]);
  });

  it("apply needs the dry run's fingerprint (409 otherwise), then writes", async () => {
    const file = new Blob([await syntheticResponsesXlsx()]);
    expect((await post(file, { mode: "apply" })).status).toBe(409);
    expect((await post(file, { mode: "apply", fingerprint: "0".repeat(64) })).status).toBe(409);
    const { fingerprint } = await (await post(file, { mode: "dry-run" })).json();
    const res = await post(file, { mode: "apply", fingerprint });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ mode: "apply", applied: { created: 4 } });
    expect(m.db!.select().from(sheetGradings).all()).toHaveLength(4);
  });

  it("refuses a task of another course, an unreadable file and an oversized body", async () => {
    const other = m.db!.insert(courses).values({ moodleCourseId: 99, name: "Other", createdAt: w.now }).returning().get().id;
    const foreign = m.db!.insert(tasks).values({ courseId: other, slug: "x", title: "X", createdAt: w.now }).returning().get().id;
    expect((await post(new Blob([await syntheticResponsesXlsx()]), { mode: "dry-run", taskId: String(foreign) })).status).toBe(400);
    const bad = await post(new Blob(["not a workbook"]), { mode: "dry-run" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/Not a readable .xlsx/);
    const big = new Request("http://localhost/x", { method: "POST", headers: { "content-length": String(20 * 1024 * 1024) }, body: "x" });
    expect((await POST(big)).status).toBe(413);
  });

  it("caps the body it reads even without a content-length (chunked upload): 413, nothing parsed", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        if (sent > 20) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const req = new Request("http://localhost/admin/import-export/responses", {
      method: "POST",
      body,
      headers: { "content-type": "multipart/form-data; boundary=x" },
      duplex: "half",
    } as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();
    const res = await POST(req);
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(20);
  });
});

