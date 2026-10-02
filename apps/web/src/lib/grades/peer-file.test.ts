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
import { analysisRuns } from "@/lib/db/schema";
import { cachedSubmission } from "./analysis";
import { peerCopies, peerSharedFile } from "./similarity";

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

  describe("several peers at once", () => {
    const REGION = (peerFile: string, lines: [number, number], peerLines: [number, number]) => ({ file: "pkg/random_walker.py", lines, peer_file: peerFile, peer_lines: peerLines, tokens: 40 });

    async function group() {
      const g = makeUser(db, "grader", "G", "g@example.test");
      const course = makeCourse(db, 1);
      const t = makeTask(db, course.id, "Task 2", 2, null);
      const [a, b, c, d] = makeStudents(db, course.id, 4, 0);
      const subs = [a, b, c, d].map((s) => makeSubmission(db, t.id, s.id));
      await cache(t.id, a, subs[0], { "pkg/random_walker.py": "l1\nl2\nl3\nl4\nl5", "pkg/extra.py": "e1" });
      await cache(t.id, b, subs[1], { "pkg/random_walker.py": "x\nl2\nl3\nl4", "pkg/secret.py": "no", "pkg/extra.py": "e2" });
      await cache(t.id, c, subs[2], { "other/random_walker.py": "l1\nl2\ny" });
      await cache(t.id, d, subs[3], { "pkg/random_walker.py": "unrelated" });
      const run = makeAnalysis(db, subs[0], { pass: 1, fail: 0, needsHuman: 0 }, [
        { studentId: b.id, score: 0.82, files: ["random_walker.py", "extra.py"] },
        { studentId: c.id, score: 0.7, files: ["random_walker.py"] },
        { studentId: d.id, score: 0.2, files: ["random_walker.py"] },
      ]);
      const report = run.report as { similarity: Record<string, unknown>[] };
      // every shared file of a hit that has regions has a region of its own: the checker's report is shaped that way
      report.similarity[0].regions = [REGION("pkg/random_walker.py", [2, 4], [2, 4]), { file: "pkg/extra.py", lines: [1, 1], peer_file: "pkg/extra.py", peer_lines: [1, 1], tokens: 12 }];
      report.similarity[1].regions = [REGION("other/random_walker.py", [1, 2], [1, 2])];
      db.update(analysisRuns).set({ report }).where(eq(analysisRuns.id, run.id)).run();
      makeAllocation(db, t.id, a.id, g.id);
      return { g, t, a, b, c, d };
    }

    it("returns this student's file and every chosen peer's copy with the matched ranges", async () => {
      const { g, t, a, b, c } = await group();
      const r = await peerCopies(db, dataDir, { id: g.id, role: "grader" }, t.id, a.id, [b.id, c.id], "pkg/random_walker.py");
      expect(r.mine).toEqual({ path: "pkg/random_walker.py", text: "l1\nl2\nl3\nl4\nl5" });
      expect(r.peers.map((p) => [p.name, p.entryPath, p.text])).toEqual([
        ["Student 02", "pkg/random_walker.py", "x\nl2\nl3\nl4"],
        ["Student 03", "other/random_walker.py", "l1\nl2\ny"],
      ]);
      expect(r.peers[0]).toMatchObject({ score: 0.82, regions: [{ lines: [2, 4], peerLines: [2, 4] }] });
      expect(r.files).toEqual(["pkg/extra.py", "pkg/random_walker.py"]);
      expect(r.skipped).toEqual([]);
    });

    it("accepts the shared file by its plain name", async () => {
      const { g, t, a, b } = await group();
      const r = await peerCopies(db, dataDir, { id: g.id, role: "grader" }, t.id, a.id, [b.id], "random_walker.py");
      expect(r.peers[0].entryPath).toBe("pkg/random_walker.py");
    });

    it("refuses a peer that is not in this student's flagged results", async () => {
      const { g, t, a, b, d } = await group();
      const grader = { id: g.id, role: "grader" as const };
      await expect(peerCopies(db, dataDir, grader, t.id, a.id, [d.id], "random_walker.py")).rejects.toThrow(AccessDeniedError); // below threshold
      await expect(peerCopies(db, dataDir, grader, t.id, a.id, [b.id, 9999], "random_walker.py")).rejects.toThrow(AccessDeniedError); // unknown
      await expect(peerCopies(db, dataDir, grader, t.id, a.id, [a.id], "random_walker.py")).rejects.toThrow(AccessDeniedError); // themself
    });

    it("leaves out a chosen peer that has no match in the requested file, and says so", async () => {
      const { g, t, a, b, c } = await group();
      const r = await peerCopies(db, dataDir, { id: g.id, role: "grader" }, t.id, a.id, [b.id, c.id], "extra.py");
      expect(r.peers.map((p) => [p.studentId, p.text])).toEqual([[b.id, "e2"]]);
      expect(r.skipped).toEqual([c.id]);
      expect(r.mine.path).toBe("pkg/extra.py");
      // a file none of the chosen peers shares is still refused outright
      await expect(peerCopies(db, dataDir, { id: g.id, role: "grader" }, t.id, a.id, [c.id], "extra.py")).rejects.toThrow(AccessDeniedError);
    });

    it("refuses files outside the flagged similarity and path traversal attempts", async () => {
      const { g, t, a, b } = await group();
      const grader = { id: g.id, role: "grader" as const };
      for (const file of ["secret.py", "pkg/secret.py", "../../etc/passwd", "pkg/../secret.py", "/etc/passwd", "..\\secret.py", "pkg/random_walker.py\u0000.png", ""]) {
        await expect(peerCopies(db, dataDir, grader, t.id, a.id, [b.id], file), file).rejects.toThrow(AccessDeniedError);
      }
    });

    it("refuses a grader who does not hold the student, and more peers than columns", async () => {
      const { g, t, a, b, c, d } = await group();
      const other = makeUser(db, "grader", "O", "o@example.test");
      await expect(peerCopies(db, dataDir, { id: other.id, role: "grader" }, t.id, a.id, [b.id], "random_walker.py")).rejects.toThrow(AccessDeniedError);
      await expect(peerCopies(db, dataDir, { id: g.id, role: "grader" }, t.id, a.id, [b.id, c.id, d.id, 99], "random_walker.py")).rejects.toThrow(/at most 3/);
      await expect(peerCopies(db, dataDir, { id: g.id, role: "grader" }, t.id, a.id, [], "random_walker.py")).rejects.toThrow(/Choose/);
    });

    it("lets an admin open any student's comparison", async () => {
      const { t, a, b } = await group();
      const admin = makeUser(db, "admin", "Admin", "admin@example.test");
      const r = await peerCopies(db, dataDir, { id: admin.id, role: "admin" }, t.id, a.id, [b.id], "random_walker.py");
      expect(r.peers).toHaveLength(1);
    });
  });
});
