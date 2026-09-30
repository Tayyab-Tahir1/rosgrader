import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeAnalysis, makeCourse, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { submissions } from "@/lib/db/schema";
import { submissionDir } from "@/lib/files/paths";
import { memoryDb, testEnv } from "@/test/helpers";
import { eq } from "drizzle-orm";
import { cachedSubmission } from "./analysis";
import { peerSharedFile } from "./similarity";

describe("peer shared file", () => {
  let db: Db;
  let dataDir: string;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    dataDir = mkdtempSync(path.join(tmpdir(), "rg-peer-"));
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  async function cache(taskId: number, student: { id: number; moodleUserId: number | null }, sub: { id: number; versionHash: string | null }, files: Record<string, string>) {
    const z = new JSZip();
    for (const [k, v] of Object.entries(files)) z.file(k, v);
    const bytes = Buffer.from(await z.generateAsync({ type: "uint8array" }));
    const dir = submissionDir(dataDir, taskId, student.moodleUserId!, sub.versionHash!);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "sub.zip"), bytes);
    db.update(submissions).set({ files: [{ name: "sub.zip", size: bytes.byteLength }] }).where(eq(submissions.id, sub.id)).run();
  }

  it("serves a flagged peer's shared file to the allocated grader only", async () => {
    const g = makeUser(db, "grader", "G", "g@example.test");
    const other = makeUser(db, "grader", "O", "o@example.test");
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 2", 2, null);
    const [a, b] = makeStudents(db, course.id, 2, 0);
    const sa = makeSubmission(db, t.id, a.id);
    const sb = makeSubmission(db, t.id, b.id);
    await cache(t.id, a, sa, { "pkg/random_walker.py": "mine" });
    await cache(t.id, b, sb, { "pkg/random_walker.py": "theirs", "pkg/secret.py": "no" });
    makeAnalysis(db, sa, { pass: 1, fail: 0, needsHuman: 0 }, [{ studentId: b.id, score: 0.82, files: ["random_walker.py"] }]);
    makeAllocation(db, t.id, a.id, g.id);
    expect(await cachedSubmission(db, dataDir, t.id, a.id)).not.toBeNull();

    const r = await peerSharedFile(db, dataDir, { id: g.id, role: "grader" }, t.id, a.id, b.id, "random_walker.py");
    expect(r).toMatchObject({ entryPath: "pkg/random_walker.py", text: "theirs", peer: { name: "Student 02" } });
    await expect(peerSharedFile(db, dataDir, { id: g.id, role: "grader" }, t.id, a.id, b.id, "secret.py")).rejects.toThrow(AccessDeniedError);
    await expect(peerSharedFile(db, dataDir, { id: other.id, role: "grader" }, t.id, a.id, b.id, "random_walker.py")).rejects.toThrow(AccessDeniedError);
  });
});
