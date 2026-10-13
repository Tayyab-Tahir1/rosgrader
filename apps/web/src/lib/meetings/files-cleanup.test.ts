import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeCourse, makeUser } from "@/lib/allocation/testing/synthetic";
import { meetings, students } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { createMeeting } from "./save";
import { participant as p, syncRoster } from "./testing";

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return { ...real, writeFile: vi.fn(real.writeFile) };
});

const PDF = new TextEncoder().encode("%PDF-1.7\n");
let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("attachments on a failed write", () => {
  it("removes the files already written when a later one fails, and saves nothing", async () => {
    testEnv();
    const db = memoryDb();
    dir = mkdtempSync(path.join(tmpdir(), "rg-meetings-"));
    const course = makeCourse(db, 777009);
    const ta = makeUser(db, "grader", "Grader Alpha", "alpha@example.test");
    syncRoster(db, course, [p(1, "Student One", { groups: [[10, "Grader Alpha"]] })], new Date("2026-10-01T00:00:00Z"));
    const studentId = db.select().from(students).get()!.id;
    const real = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).writeFile;
    vi.mocked(fsp.writeFile)
      .mockImplementationOnce(real)
      .mockImplementationOnce(() => Promise.reject(Object.assign(new Error("disk full"), { code: "ENOSPC" })));
    const files = [1, 2, 3].map((i) => ({ name: `p${i}.pdf`, bytes: PDF }));
    await expect(
      createMeeting(db, dir, { id: ta.id, role: "grader" }, course.id, studentId, { meetingDate: "2026-10-12", taskId: null, attended: true, score: null, notes: [] }, files, new Date("2026-10-13T10:00:00Z")),
    ).rejects.toThrow("disk full");
    expect(readdirSync(path.join(dir, "meetings", String(course.id)))).toEqual([]);
    expect(db.select().from(meetings).all()).toHaveLength(0);
  });
});
