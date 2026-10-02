import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeAnalysis, makeCourse, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { peerVersionTag } from "@/lib/checker-client/peers";
import type { Db } from "@/lib/db/db";
import { analysisRuns, submissions } from "@/lib/db/schema";
import { submissionDir } from "@/lib/files/paths";
import { memoryDb, testEnv } from "@/test/helpers";
import { copyBadges, peerCopies, peerSharedFile, similarityPairs } from "./similarity";

interface Region {
  file: string;
  lines: [number, number];
  peer_file: string;
  peer_lines: [number, number];
  tokens: number;
}

describe("peer copies: which peer file is served", () => {
  let db: Db;
  let dataDir: string;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    dataDir = mkdtempSync(path.join(tmpdir(), "rg-copies-"));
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

  /** Student A (allocated to the grader) with analysis results listing the given hits; B and C are the peers. */
  async function world(
    mine: Record<string, string>,
    peers: Record<string, string>[],
    hits: { index: number; shared?: string[]; regions?: Region[]; score?: number }[],
    peerVersions = true,
  ) {
    const grader = makeUser(db, "grader", "G", "g@example.test");
    const course = makeCourse(db, 1);
    const task = makeTask(db, course.id, "Task 2", 2, null);
    const people = makeStudents(db, course.id, 1 + peers.length, 0);
    const subs = people.map((p) => makeSubmission(db, task.id, p.id));
    await cache(task.id, people[0], subs[0], mine);
    for (const [i, files] of peers.entries()) await cache(task.id, people[i + 1], subs[i + 1], files);
    const run = makeAnalysis(db, subs[0], { pass: 1, fail: 0, needsHuman: 0 }, []);
    const report = run.report as Record<string, unknown>;
    report.similarity = hits.map((h) => ({ peer_id: `student-${people[h.index + 1].id}`, score: h.score ?? 0.9, shared_files: h.shared ?? [], regions: h.regions ?? [] }));
    if (peerVersions) report.peer_versions = Object.fromEntries(peers.map((_, i) => [`student-${people[i + 1].id}`, peerVersionTag(subs[i + 1].versionHash!)]));
    db.update(analysisRuns).set({ report }).where(eq(analysisRuns.id, run.id)).run();
    makeAllocation(db, task.id, people[0].id, grader.id);
    return { actor: { id: grader.id, role: "grader" as const }, task, people, subs, run };
  }

  const region = (file: string, lines: [number, number], peerFile: string, peerLines: [number, number], tokens: number): Region => ({ file, lines, peer_file: peerFile, peer_lines: peerLines, tokens });

  it("serves a peer file only if it is a shared file or the peer file of one of the hit's regions", async () => {
    const w = await world(
      { "a/main.py": "other", "pkg/main.py": "mine" },
      [{ "pkg/helper.py": "their helper", "pkg/main.py": "their main (never listed)" }],
      [{ index: 0, shared: [], regions: [region("pkg/main.py", [1, 2], "pkg/helper.py", [3, 4], 40)] }],
    );
    const r = await peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [w.people[1].id], "main.py");
    expect(r.mine.path).toBe("pkg/main.py"); // the entry the region names, not the first file called main.py
    expect(r.peers.map((p) => [p.entryPath, p.text])).toEqual([["pkg/helper.py", "their helper"]]);
  });

  it("leaves a peer out when its listed file is not in its archive instead of guessing by name", async () => {
    const w = await world(
      { "pkg/main.py": "mine" },
      [{ "pkg/main.py": "their main (never listed)" }],
      [{ index: 0, shared: [], regions: [region("pkg/main.py", [1, 2], "pkg/helper.py", [3, 4], 40)] }],
    );
    const r = await peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [w.people[1].id], "main.py");
    expect(r.peers).toEqual([]);
    expect(r.skipped).toEqual([w.people[1].id]);
  });

  it("still serves a peer's same-named shared file when the hit lists it by name (older reports)", async () => {
    const w = await world({ "pkg/main.py": "mine" }, [{ "pkg/main.py": "theirs" }], [{ index: 0, shared: ["main.py"] }]);
    const r = await peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [w.people[1].id], "main.py");
    expect(r.peers[0].text).toBe("theirs");
    await expect(peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [w.people[1].id], "other.py")).rejects.toThrow(AccessDeniedError);
  });

  describe("several peer files for one file of mine", () => {
    const mineFiles = { "pkg/node.py": "n1\nn2\nn3\nn4\nn5" };
    const theirs = { "pkg/util.py": "u", "pkg/node.py": "theirs node", "pkg/secret.py": "no" };
    const hits = [
      {
        index: 0,
        shared: [] as string[],
        regions: [region("pkg/node.py", [1, 2], "pkg/util.py", [1, 2], 40), region("pkg/node.py", [4, 5], "pkg/node.py", [4, 5], 20)],
      },
    ];

    it("without a hint, takes the peer file with the most matched tokens", async () => {
      const w = await world(mineFiles, [theirs], hits);
      const r = await peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [w.people[1].id], "node.py");
      expect(r.peers[0].entryPath).toBe("pkg/util.py");
      expect(r.peers[0].regions.map((x) => x.lines)).toEqual([[1, 2]]);
      expect(r.peers[0].options).toEqual(["pkg/node.py", "pkg/util.py"]);
    });

    it("opens the peer file whose region covers the requested line", async () => {
      const w = await world(mineFiles, [theirs], hits);
      const r = await peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [w.people[1].id], "node.py", { line: 4 });
      expect(r.peers[0].entryPath).toBe("pkg/node.py");
      expect(r.peers[0].text).toBe("theirs node");
      expect(r.peers[0].regions.map((x) => x.lines)).toEqual([[4, 5]]);
    });

    it("lets the viewer pick one of the offered peer files, and nothing else", async () => {
      const w = await world(mineFiles, [theirs], hits);
      const id = w.people[1].id;
      const picked = await peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [id], "node.py", { peerFiles: { [id]: "pkg/node.py" } });
      expect(picked.peers[0].entryPath).toBe("pkg/node.py");
      await expect(peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [id], "node.py", { peerFiles: { [id]: "pkg/secret.py" } })).rejects.toThrow(AccessDeniedError);
      await expect(peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [id], "node.py", { peerFiles: { [id]: "../../etc/passwd" } })).rejects.toThrow(AccessDeniedError);
    });
  });

  describe("a peer who resubmitted after the analysis", () => {
    const hits = [{ index: 0, shared: ["main.py"], regions: [region("pkg/main.py", [1, 2], "pkg/main.py", [1, 2], 40)] }];

    it("is refused with a message that says to re-analyse, and leaves the group and the chips until then", async () => {
      const w = await world({ "pkg/main.py": "mine" }, [{ "pkg/main.py": "theirs" }], hits);
      const admin = makeUser(db, "admin", "Admin", "a@example.test");
      const asAdmin = { id: admin.id, role: "admin" as const };
      expect(similarityPairs(db, asAdmin, w.task.id).groups).toHaveLength(1);
      expect(copyBadges(db, asAdmin, w.task.id).has(w.people[0].id)).toBe(true);

      // B resubmits: a new version hash (and so a new archive path)
      db.update(submissions).set({ versionHash: "resubmitted" }).where(eq(submissions.id, w.subs[1].id)).run();

      await expect(peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [w.people[1].id], "main.py")).rejects.toThrow(/resubmitted — re-analyse/);
      await expect(peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [w.people[1].id], "main.py")).rejects.toBeInstanceOf(DomainError);
      expect(similarityPairs(db, asAdmin, w.task.id).groups).toEqual([]);
      expect(similarityPairs(db, asAdmin, w.task.id).pairs).toEqual([]);
      expect(copyBadges(db, asAdmin, w.task.id).size).toBe(0);
    });

    it("does not affect runs recorded before the peer versions were kept", async () => {
      const w = await world({ "pkg/main.py": "mine" }, [{ "pkg/main.py": "theirs" }], hits, false);
      db.update(submissions).set({ versionHash: "resubmitted" }).where(eq(submissions.id, w.subs[1].id)).run();
      const admin = makeUser(db, "admin", "Admin", "a@example.test");
      expect(similarityPairs(db, { id: admin.id, role: "admin" }, w.task.id).groups).toHaveLength(1);
    });
  });
  describe("the checker's own report for same-named files (shared_files holds the subject's base names)", () => {
    const mine = { "a/main.py": "decoy", "pkg/main.py": "copied", "pkg/other.py": "o" };
    const theirs = { "pkg/helper.py": "B helper (copied)", "pkg/main.py": "B private main" };
    // what the checker emits for: A's pkg/main.py = B's pkg/helper.py
    const hits = [{ index: 0, shared: ["main.py"], regions: [region("pkg/main.py", [1, 6], "pkg/helper.py", [1, 6], 40)] }];

    it("does not serve a peer file that no region names because it shares a base name with a listed file", async () => {
      const w = await world(mine, [theirs], hits);
      const id = w.people[1].id;
      // the decoy a/main.py has no region: nothing of B's is served for it
      await expect(peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [id], "a/main.py")).rejects.toThrow(AccessDeniedError);
      const r = await peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [id], "pkg/main.py");
      expect(r.peers.map((p) => [p.entryPath, p.text])).toEqual([["pkg/helper.py", "B helper (copied)"]]);
      expect(r.peers[0].options).toEqual(["pkg/helper.py"]);
    });

    it("keeps the single-peer panel to the same files", async () => {
      const w = await world(mine, [theirs], hits);
      const id = w.people[1].id;
      const served = await peerSharedFile(db, dataDir, w.actor, w.task.id, w.people[0].id, id, "main.py");
      expect(served.entryPath).toBe("pkg/helper.py");
      expect(served.text).toBe("B helper (copied)");
      await expect(peerSharedFile(db, dataDir, w.actor, w.task.id, w.people[0].id, id, "a/main.py")).rejects.toThrow(AccessDeniedError);
      await expect(peerSharedFile(db, dataDir, w.actor, w.task.id, w.people[0].id, id, "other.py")).rejects.toThrow(AccessDeniedError);
    });

    it("keeps the base-name fallback for reports that have no regions at all", async () => {
      const w = await world({ "pkg/main.py": "mine" }, [{ "pkg/main.py": "theirs" }], [{ index: 0, shared: ["main.py"] }]);
      const served = await peerSharedFile(db, dataDir, w.actor, w.task.id, w.people[0].id, w.people[1].id, "main.py");
      expect(served.text).toBe("theirs");
    });
  });

  it("refuses the single-peer panel's file for a peer who resubmitted", async () => {
    const w = await world({ "pkg/main.py": "mine" }, [{ "pkg/main.py": "theirs" }], [{ index: 0, shared: ["main.py"], regions: [region("pkg/main.py", [1, 2], "pkg/main.py", [1, 2], 40)] }]);
    db.update(submissions).set({ versionHash: "resubmitted" }).where(eq(submissions.id, w.subs[1].id)).run();
    await expect(peerSharedFile(db, dataDir, w.actor, w.task.id, w.people[0].id, w.people[1].id, "main.py")).rejects.toThrow(/resubmitted — re-analyse/);
  });

  it("stops between archive reads once its signal is aborted", async () => {
    const w = await world({ "pkg/main.py": "mine" }, [{ "pkg/main.py": "theirs" }], [{ index: 0, shared: ["main.py"], regions: [region("pkg/main.py", [1, 2], "pkg/main.py", [1, 2], 40)] }]);
    const controller = new AbortController();
    controller.abort();
    await expect(peerCopies(db, dataDir, w.actor, w.task.id, w.people[0].id, [w.people[1].id], "main.py", { signal: controller.signal })).rejects.toThrow();
  });
});
