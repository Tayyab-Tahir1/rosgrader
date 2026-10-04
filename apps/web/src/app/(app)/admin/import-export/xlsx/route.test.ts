import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog, gradingMarks } from "@/lib/db/schema";
import { addOrUpdateCourseFromMoodle } from "@/lib/moodle/courses";
import { createFakeMoodle, GOOD_TOKEN, loadCourseFixture } from "@/lib/moodle/testing/fake-moodle";
import { chunkedRequest } from "@/test/chunked-request";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";

const m = vi.hoisted(() => ({ db: null as Db | null, admin: null as { id: number; role: "admin" } | null, course: null as { id: number } | null }));
vi.mock("@/lib/db/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/db/db")>()), getDb: () => m.db }));
vi.mock("@/lib/auth/server", () => ({ actorOf: (u: { id: number; role: "admin" }) => ({ id: u.id, role: u.role }) }));
vi.mock("../../../_lib/admin-route", () => ({ adminFromRequest: async () => ({ admin: m.admin }) }));
vi.mock("../../../_lib/context", () => ({ currentCourse: async () => m.course }));

const { POST } = await import("./route");

async function workbook(comments = ""): Promise<Blob> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Task2");
  ws.addRow(["Eesnimi", "Perekonnanimi", "Package number", "HW submitted", "Grader", "Done", "Comments"]);
  ws.addRow(["Alpha", "Student", 900001, "Yes", "", "x", comments]);
  return new Blob([new Uint8Array(await wb.xlsx.writeBuffer())]);
}

function post(file: Blob, fields: Record<string, string>): Promise<Response> {
  const body = new FormData();
  body.set("file", new File([file], "Grading.xlsx"));
  body.set("courseId", String(m.course!.id));
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return POST(new Request("http://localhost/admin/import-export/xlsx", { method: "POST", body }));
}

const dryRun = async (file: Blob, fields: Record<string, string> = {}) => (await (await post(file, { mode: "dry-run", ...fields })).json()) as { fingerprint: string };
const marks = () => m.db!.select().from(gradingMarks).all().length;

beforeEach(async () => {
  testEnv();
  m.db = memoryDb();
  m.admin = { id: insertUser(m.db, "admin").id, role: "admin" };
  const fake = createFakeMoodle([loadCourseFixture("course-37892-2026-autumn")]);
  m.course = (await addOrUpdateCourseFromMoodle({ db: m.db, moodle: fake.client }, m.admin, 37892, GOOD_TOKEN)).course;
});

describe("POST /admin/import-export/xlsx and the dry-run fingerprint", () => {
  it("the dry run returns a fingerprint, and Apply with it writes the import", async () => {
    const file = await workbook();
    const { fingerprint } = await dryRun(file);
    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    const res = await post(file, { mode: "apply", fingerprint });
    expect(res.status).toBe(200);
    expect(marks()).toBe(1);
  });

  it("refuses Apply without a fingerprint (no dry run), with 409", async () => {
    const res = await post(await workbook(), { mode: "apply" });
    expect(res.status).toBe(409);
    expect(marks()).toBe(0);
  });

  it("refuses Apply of another file than the dry run's (chosen while the dry run was in flight), with 409", async () => {
    const { fingerprint } = await dryRun(await workbook());
    const res = await post(await workbook("a different workbook"), { mode: "apply", fingerprint });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/dry run again/);
    expect(marks()).toBe(0);
  });

  it("refuses Apply when the database changed after the dry run, with 409", async () => {
    const file = await workbook();
    const { fingerprint } = await dryRun(file);
    const other = await workbook("meanwhile");
    expect((await post(other, { mode: "apply", fingerprint: (await dryRun(other)).fingerprint })).status).toBe(200);
    expect((await post(file, { mode: "apply", fingerprint })).status).toBe(409);
    expect(m.db!.select().from(auditLog).all().filter((a) => a.action === "excel.import")).toHaveLength(1);
  });

  it("refuses Replace toggled after the dry run, and a missing dryRunOverwrite counts as off", async () => {
    const file = await workbook();
    const { fingerprint } = await dryRun(file);
    expect((await post(file, { mode: "apply", fingerprint, overwrite: "on" })).status).toBe(409);
    expect((await post(file, { mode: "apply", fingerprint, overwrite: "on", dryRunOverwrite: "off" })).status).toBe(409);
    const replaced = await dryRun(file, { overwrite: "on" });
    expect((await post(file, { mode: "apply", fingerprint: replaced.fingerprint, overwrite: "on", dryRunOverwrite: "on" })).status).toBe(200);
  });

  it("answers a database failure generically (503) and does not echo SQLite's text", async () => {
    const file = await workbook();
    const { fingerprint } = await dryRun(file);
    const failing = Object.assign(new Error("database is locked (internal detail)"), { name: "SqliteError" });
    const spy = vi.spyOn(m.db!, "transaction").mockImplementation(() => {
      throw failing;
    });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post(file, { mode: "apply", fingerprint });
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain("internal detail");
    expect(quiet).toHaveBeenCalled();
    spy.mockRestore();
    quiet.mockRestore();
  });

  it("caps the body it reads without a content-length (chunked): 413", async () => {
    const { request, pulled } = chunkedRequest("http://localhost/admin/import-export/xlsx", 20);
    expect((await POST(request)).status).toBe(413);
    expect(pulled()).toBeLessThan(20);
  });
});
