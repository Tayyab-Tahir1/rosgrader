import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeCourse, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, referenceSources, tasks } from "@/lib/db/schema";
import { aiRunVersion } from "@/lib/ai/gather";
import { memoryDb, testEnv } from "@/test/helpers";
import { parseGithubUrl, REFERENCE_LIMITS } from "./github";
import { matchReferenceFiles, taskNumber } from "./match";
import { DEFAULT_REFERENCE_URL, REFERENCE_CHECK_EVERY_MS, REFERENCE_RETRY_AFTER_MS, refreshDueReferences, referenceDue, referenceStatus, referenceTextsForTask, refreshReference, setReferenceToken, setReferenceUrl, setTaskReferencePaths, taskReference } from "./store";

/** The layout of the IAS0220 reference repository (paths only). */
const REPO = [
  "README.md",
  "package.xml",
  "setup.py",
  "config/simple_control_v2.yaml",
  "config/differential_robot_rviz_task7.rviz",
  "mujoco/my_robot.xml",
  "ias0220_999999/__init__.py",
  "ias0220_999999/task3/random_walker.py",
  "ias0220_999999/task4/odometry.py",
  "ias0220_999999/task5/object_recognition.py",
  "ias0220_999999/task7/simple_control.py",
  "launch/task2/task2.launch.py",
  "launch/task3/task3_2.launch.py",
  "launch/task4/task4_1.launch.py",
  "launch/task4/task4_2.launch.py",
  "launch/task5/task5_1.launch.py",
  "launch/task5/task5_2.launch.py",
];

describe("S41: GitHub links", () => {
  it("accepts a repository link (with .git or a branch) and refuses anything else", () => {
    expect(parseGithubUrl("https://github.com/Centre-for-Biorobotics/ias0220_mujoco")).toEqual({ owner: "Centre-for-Biorobotics", repo: "ias0220_mujoco", branch: null });
    expect(parseGithubUrl("https://github.com/o/r.git")).toMatchObject({ repo: "r" });
    expect(parseGithubUrl("https://github.com/o/r/tree/dev/2026")).toMatchObject({ branch: "dev/2026" });
    for (const bad of ["http://github.com/o/r", "https://gitlab.com/o/r", "https://github.com/o", "https://github.com.evil.test/o/r", "https://u:p@github.com/o/r", "https://github.com:8443/o/r", "https://github.com/o/r/blob/main/x.py", "https://github.com/o/r/tree/%E0%A4%A", "not a url"]) {
      expect(() => parseGithubUrl(bad), bad).toThrow(DomainError);
    }
  });
});

describe("S41: a task's reference files", () => {
  it("reads the task number from its title", () => {
    expect(taskNumber("Task 4.1")).toEqual({ major: 4, minor: 1 });
    expect(taskNumber("Task 2 — URDF")).toEqual({ major: 2, minor: null });
    expect(taskNumber("task-3_2")).toEqual({ major: 3, minor: 2 });
    // a number after a gap is part of the name, not the task part
    expect(taskNumber("Task 2 - 3D robot")).toEqual({ major: 2, minor: null });
    expect(taskNumber("Task 4.12")).toEqual({ major: 4, minor: 12 });
    expect(taskNumber("Final exam")).toBeNull();
  });

  it("takes the task's folder and the files named for it, never another part's", () => {
    expect(matchReferenceFiles(REPO, "Task 4.1")).toEqual(["ias0220_999999/task4/odometry.py", "launch/task4/task4_1.launch.py"]);
    expect(matchReferenceFiles(REPO, "Task 4.2")).toEqual(["ias0220_999999/task4/odometry.py", "launch/task4/task4_2.launch.py"]);
    expect(matchReferenceFiles(REPO, "Task 3.2")).toEqual(["ias0220_999999/task3/random_walker.py", "launch/task3/task3_2.launch.py"]);
    expect(matchReferenceFiles(REPO, "Task 2")).toEqual(["launch/task2/task2.launch.py"]);
    // task 1 isn't task 10–19 either
    expect(matchReferenceFiles([...REPO, "launch/task10/x.py"], "Task 1")).toEqual([]);
    expect(matchReferenceFiles(REPO, "Exam")).toEqual([]);
  });
});

const blobSha = (path: string, text: string) => createHash("sha1").update(`${path}\0${text}`).digest("hex");

/**
 * A fake GitHub. With `privateToken` it is a private repository: every request needs that token, and the files come
 * only through the API's blob endpoint (S42).
 */
function fakeGithub(trees: { sha: string; files: Record<string, string>; truncated?: boolean; sizes?: Record<string, number> }[], onTree?: () => void, privateToken?: string) {
  let at = 0;
  const calls: string[] = [];
  const auth: (string | null)[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push(url);
    const authorization = new Headers(init?.headers).get("authorization");
    auth.push(authorization);
    const tree = trees[Math.min(at, trees.length - 1)];
    if (privateToken !== undefined) {
      if (url.startsWith("https://raw.githubusercontent.com/")) return new Response("404: Not Found", { status: 404 });
      if (authorization === null) return Response.json({ message: "Not Found" }, { status: 404 });
      if (authorization !== `Bearer ${privateToken}`) return Response.json({ message: "Bad credentials" }, { status: 401 });
    }
    if (url.endsWith("/repos/Centre-for-Biorobotics/ias0220_mujoco")) return Response.json({ default_branch: "main" });
    if (url.includes("/git/trees/main")) {
      onTree?.();
      const entries = Object.entries(tree.files).map(([path, text]) => ({ path, type: "blob", sha: blobSha(path, text), size: tree.sizes?.[path] ?? text.length }));
      return Response.json({ sha: tree.sha, truncated: tree.truncated ?? false, tree: entries });
    }
    const blob = /\/git\/blobs\/([0-9a-f]+)$/.exec(url);
    if (blob) {
      const hit = Object.entries(tree.files).find(([path, text]) => blobSha(path, text) === blob[1]);
      return hit ? new Response(hit[1]) : Response.json({ message: "Not Found" }, { status: 404 });
    }
    const m = /\/ias0220_mujoco\/main\/(.+)$/.exec(url);
    if (m) return new Response(tree.files[decodeURIComponent(m[1])] ?? "", { status: tree.files[decodeURIComponent(m[1])] === undefined ? 404 : 200 });
    return new Response("?", { status: 500 });
  };
  return { fetch, calls, auth, next: () => (at += 1) };
}

describe("S41: keeping the reference up to date", () => {
  let db: Db;
  let admin: { id: number; role: "admin" };
  let courseId: number;
  let taskId: number;
  const t0 = new Date("2026-10-08T10:00:00Z");
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    admin = { id: makeUser(db, "admin", "Admin", "admin@example.test").id, role: "admin" };
    courseId = makeCourse(db, 1).id;
    taskId = makeTask(db, courseId, "Task 4.1", 4, null).id;
  });

  it("uses the IAS0220 repository by default, downloads its text files once, and only re-reads a changed tree", async () => {
    expect(referenceStatus(db, courseId)).toMatchObject({ url: DEFAULT_REFERENCE_URL, enabled: true, checkedAt: null });
    expect(referenceDue(referenceStatus(db, courseId), t0)).toBe(true);
    const gh = fakeGithub([
      { sha: "t1", files: { "ias0220_999999/task4/odometry.py": "x = 1", "launch/task4/task4_1.launch.py": "L", "config/a.rviz": "R", ".github/ci.yml": "C" } },
      { sha: "t2", files: { "ias0220_999999/task4/odometry.py": "x = 2" } },
    ]);
    expect(await refreshReference(db, courseId, { fetch: gh.fetch }, t0)).toEqual({ changed: true, fileCount: 2 });
    expect(referenceTextsForTask(db, taskId)).toEqual([
      { path: "ias0220_999999/task4/odometry.py", text: "x = 1" },
      { path: "launch/task4/task4_1.launch.py", text: "L" },
    ]);
    expect(referenceDue(referenceStatus(db, courseId), new Date(t0.getTime() + REFERENCE_CHECK_EVERY_MS - 1))).toBe(false);
    // same tree: one listing, no file reads
    const before = gh.calls.length;
    expect(await refreshReference(db, courseId, { fetch: gh.fetch }, t0)).toEqual({ changed: false, fileCount: 2 });
    expect(gh.calls.length - before).toBe(2);
    gh.next();
    await refreshReference(db, courseId, { fetch: gh.fetch }, t0);
    expect(referenceTextsForTask(db, taskId)).toEqual([{ path: "ias0220_999999/task4/odometry.py", text: "x = 2" }]);
  });

  it("the daily pass reads only the courses that are due, and an archived course never", async () => {
    const gh = fakeGithub([{ sha: "t1", files: { "ias0220_999999/task4/odometry.py": "x = 1" } }]);
    const archived = makeCourse(db, 2).id;
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, archived)).run();
    expect(await refreshDueReferences(db, { fetch: gh.fetch }, t0)).toBe(1);
    const calls = gh.calls.length;
    expect(await refreshDueReferences(db, { fetch: gh.fetch }, new Date(t0.getTime() + 60_000))).toBe(0);
    expect(gh.calls.length).toBe(calls);
    expect(referenceStatus(db, archived).checkedAt).toBeNull();
    // a day later it is checked again (same tree: nothing re-read)
    expect(await refreshDueReferences(db, { fetch: gh.fetch }, new Date(t0.getTime() + REFERENCE_CHECK_EVERY_MS))).toBe(0);
    expect(gh.calls.length).toBe(calls + 2);
  });

  it("a failed check is recorded, the earlier files stay, and it is tried again an hour later (not a day)", async () => {
    const gh = fakeGithub([{ sha: "t1", files: { "ias0220_999999/task4/odometry.py": "x = 1" } }]);
    await refreshReference(db, courseId, { fetch: gh.fetch }, t0);
    const later = new Date(t0.getTime() + REFERENCE_CHECK_EVERY_MS);
    const down = async () => new Response("rate", { status: 403 });
    await expect(refreshReference(db, courseId, { fetch: down }, later)).rejects.toThrow(/limiting requests/);
    expect(referenceStatus(db, courseId)).toMatchObject({ error: expect.stringMatching(/limiting requests/), failedAt: later, checkedAt: t0 });
    expect(referenceTextsForTask(db, taskId)).toHaveLength(1);
    expect(referenceDue(referenceStatus(db, courseId), new Date(later.getTime() + REFERENCE_RETRY_AFTER_MS - 1))).toBe(false);
    const retry = new Date(later.getTime() + REFERENCE_RETRY_AFTER_MS);
    expect(referenceDue(referenceStatus(db, courseId), retry)).toBe(true);
    await refreshDueReferences(db, { fetch: gh.fetch }, retry);
    expect(referenceStatus(db, courseId)).toMatchObject({ error: null, failedAt: null, checkedAt: retry });
  });

  it("a repository GitHub can only list in part is refused, and files over the size caps are left out and counted", async () => {
    const big = fakeGithub([{ sha: "t1", truncated: true, files: { "ias0220_999999/task4/odometry.py": "x" } }]);
    await expect(refreshReference(db, courseId, { fetch: big.fetch }, t0)).rejects.toThrow(/too big/);
    expect(referenceTextsForTask(db, taskId)).toEqual([]);
    const sized = fakeGithub([
      { sha: "t2", files: { "ias0220_999999/task4/odometry.py": "x = 1", "ias0220_999999/task4/huge.py": "h" }, sizes: { "ias0220_999999/task4/huge.py": REFERENCE_LIMITS.maxFileBytes + 1 } },
    ]);
    expect(await refreshReference(db, courseId, { fetch: sized.fetch }, new Date(t0.getTime() + REFERENCE_RETRY_AFTER_MS))).toEqual({ changed: true, fileCount: 1 });
    expect(referenceStatus(db, courseId).skipped).toBe(1);
    expect(sized.calls.some((u) => u.endsWith("huge.py"))).toBe(false);
  });

  it("a link changed during the check stores nothing, and two checks at once share one download", async () => {
    const files = { "ias0220_999999/task4/odometry.py": "x = 1" };
    const racing = fakeGithub([{ sha: "t1", files }], () => setReferenceUrl(db, admin, courseId, "https://github.com/o/other", t0));
    await expect(refreshReference(db, courseId, { fetch: racing.fetch }, t0)).rejects.toThrow(/link or access token changed/);
    expect(referenceStatus(db, courseId)).toMatchObject({ url: "https://github.com/o/other", fileCount: 0, fetchedAt: null, error: null });
    expect(referenceTextsForTask(db, taskId)).toEqual([]);

    setReferenceUrl(db, admin, courseId, DEFAULT_REFERENCE_URL, t0);
    const gh = fakeGithub([{ sha: "t1", files }]);
    const [a, b] = await Promise.all([refreshReference(db, courseId, { fetch: gh.fetch }, t0), refreshReference(db, courseId, { fetch: gh.fetch }, t0)]);
    expect(a).toEqual(b);
    // repository, tree, one file — once
    expect(gh.calls).toHaveLength(3);
    await expect(refreshReference(db, 9999, { fetch: gh.fetch }, t0)).rejects.toThrow(/Course not found/);
  });

  it("admins set or clear the link (graders can't); a new link starts empty", async () => {
    const gh = fakeGithub([{ sha: "t1", files: { "ias0220_999999/task4/odometry.py": "x = 1" } }]);
    await refreshReference(db, courseId, { fetch: gh.fetch }, t0);
    const grader = { id: makeUser(db, "grader", "G", "g@example.test").id, role: "grader" as const };
    expect(() => setReferenceUrl(db, grader, courseId, "https://github.com/o/r", t0)).toThrow(AccessDeniedError);
    expect(() => setReferenceUrl(db, admin, courseId, "https://example.test/o/r", t0)).toThrow(DomainError);
    setReferenceUrl(db, admin, courseId, "https://github.com/o/r", t0);
    expect(referenceStatus(db, courseId)).toMatchObject({ url: "https://github.com/o/r", fileCount: 0, checkedAt: null });
    expect(referenceTextsForTask(db, taskId)).toEqual([]);
    setReferenceUrl(db, admin, courseId, "", t0);
    expect(referenceStatus(db, courseId).enabled).toBe(false);
    expect(referenceDue(referenceStatus(db, courseId), t0)).toBe(false);
    await expect(refreshReference(db, courseId, { fetch: gh.fetch }, t0)).rejects.toThrow(/no reference repository/);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "reference.set")).all()).toHaveLength(2);
  });

  it("Refresh now right after a link change starts its own check, not the one being discarded", async () => {
    const files = { "ias0220_999999/task4/odometry.py": "x = 1" };
    const newUrl = `${DEFAULT_REFERENCE_URL}/tree/main`;
    let second: Promise<unknown> | null = null;
    let changed = false;
    const gh = fakeGithub([{ sha: "t1", files }], () => {
      if (changed) return;
      changed = true;
      setReferenceUrl(db, admin, courseId, newUrl, t0);
      second = refreshReference(db, courseId, { fetch: gh.fetch }, t0);
    });
    await expect(refreshReference(db, courseId, { fetch: gh.fetch }, t0)).rejects.toThrow(/link or access token changed/);
    await expect(second).resolves.toEqual({ changed: true, fileCount: 1 });
    expect(referenceStatus(db, courseId)).toMatchObject({ url: newUrl, fileCount: 1, error: null });
  });

  it("a kept AI run goes stale when the task's reference files change, not when other files do", async () => {
    const before = aiRunVersion(db, taskId, "analysis:1");
    expect(before).toBe("analysis:1;sheet:0;ref:none");
    const gh = fakeGithub([
      { sha: "t1", files: { "ias0220_999999/task4/odometry.py": "x = 1", "README.md": "a" } },
      { sha: "t2", files: { "ias0220_999999/task4/odometry.py": "x = 1", "README.md": "b" } },
      { sha: "t3", files: { "ias0220_999999/task4/odometry.py": "x = 2", "README.md": "b" } },
    ]);
    await refreshReference(db, courseId, { fetch: gh.fetch }, t0);
    const first = aiRunVersion(db, taskId, "analysis:1");
    expect(first).not.toBe(before);
    gh.next();
    await refreshReference(db, courseId, { fetch: gh.fetch }, t0);
    expect(aiRunVersion(db, taskId, "analysis:1")).toBe(first);
    gh.next();
    await refreshReference(db, courseId, { fetch: gh.fetch }, t0);
    expect(aiRunVersion(db, taskId, "analysis:1")).not.toBe(first);
  });

  it("an admin can replace a task's automatic match, and go back to it", async () => {
    const gh = fakeGithub([{ sha: "t1", files: { "ias0220_999999/task4/odometry.py": "o", "launch/task4/task4_1.launch.py": "L", "mujoco/my_robot.xml": "M" } }]);
    await refreshReference(db, courseId, { fetch: gh.fetch }, t0);
    expect(taskReference(db, taskId)).toMatchObject({ automatic: true, paths: ["ias0220_999999/task4/odometry.py", "launch/task4/task4_1.launch.py"] });
    setTaskReferencePaths(db, admin, taskId, ["mujoco/my_robot.xml", "not/in/the/repo.py", "mujoco/my_robot.xml"], t0);
    expect(taskReference(db, taskId)).toMatchObject({ automatic: false, paths: ["mujoco/my_robot.xml"] });
    expect(db.select({ p: tasks.referencePaths }).from(tasks).where(eq(tasks.id, taskId)).get()?.p).toEqual(["mujoco/my_robot.xml"]);
    setTaskReferencePaths(db, admin, taskId, null, t0);
    expect(taskReference(db, taskId).automatic).toBe(true);
  });

  describe("S42: a private repository with an access token", () => {
    const TOKEN = `github_pat_${"A1b2".repeat(20)}`;
    const files = { "ias0220_999999/task4/odometry.py": "x = 1", "launch/task4/task4_1.launch.py": "L" };

    it("without a token GitHub hides the repository, and the admin is told to save one", async () => {
      const gh = fakeGithub([{ sha: "t1", files }], undefined, TOKEN);
      await expect(refreshReference(db, courseId, { fetch: gh.fetch }, t0)).rejects.toThrow(/If it is private, save an access token/);
      expect(gh.auth.every((a) => a === null)).toBe(true);
    });

    it("an admin saves the token (encrypted, never logged); the files are read through the API with it, never the raw host", async () => {
      const grader = { id: makeUser(db, "grader", "G", "g@example.test").id, role: "grader" as const };
      expect(() => setReferenceToken(db, grader, courseId, TOKEN, t0)).toThrow(AccessDeniedError);
      expect(() => setReferenceToken(db, admin, courseId, "my password", t0)).toThrow(/isn't a GitHub access token/);
      setReferenceToken(db, admin, courseId, `  ${TOKEN}\n`, t0);
      expect(referenceStatus(db, courseId)).toMatchObject({ hasToken: true, url: DEFAULT_REFERENCE_URL });
      expect(referenceDue(referenceStatus(db, courseId), t0)).toBe(true);
      const stored = db.select().from(referenceSources).where(eq(referenceSources.courseId, courseId)).get();
      expect(stored?.tokenEnc).toBeTruthy();
      expect(stored?.tokenEnc).not.toContain(TOKEN);
      expect(JSON.stringify(db.select().from(auditLog).all())).not.toContain(TOKEN);

      const gh = fakeGithub([{ sha: "t1", files }], undefined, TOKEN);
      expect(await refreshReference(db, courseId, { fetch: gh.fetch }, t0)).toEqual({ changed: true, fileCount: 2 });
      expect(referenceTextsForTask(db, taskId)).toEqual([
        { path: "ias0220_999999/task4/odometry.py", text: "x = 1" },
        { path: "launch/task4/task4_1.launch.py", text: "L" },
      ]);
      expect(gh.auth.every((a) => a === `Bearer ${TOKEN}`)).toBe(true);
      expect(gh.calls.filter((u) => u.includes("/git/blobs/"))).toHaveLength(2);
      expect(gh.calls.some((u) => u.startsWith("https://raw.githubusercontent.com/"))).toBe(false);
    });

    it("a refused token says so; removing it, or turning the reference off, forgets it", async () => {
      setReferenceToken(db, admin, courseId, `ghp_${"z".repeat(36)}`, t0);
      const gh = fakeGithub([{ sha: "t1", files }], undefined, TOKEN);
      await expect(refreshReference(db, courseId, { fetch: gh.fetch }, t0)).rejects.toThrow(/refused the access token/);
      expect(referenceStatus(db, courseId).error).toMatch(/save a new one/);
      setReferenceToken(db, admin, courseId, null, t0);
      expect(referenceStatus(db, courseId).hasToken).toBe(false);
      setReferenceToken(db, admin, courseId, TOKEN, t0);
      setReferenceUrl(db, admin, courseId, "https://github.com/centre-for-biorobotics/other/tree/2026", t0);
      expect(referenceStatus(db, courseId).hasToken).toBe(true);
      // a repository of another owner never gets this token
      setReferenceUrl(db, admin, courseId, "https://github.com/someone-else/r", t0);
      expect(referenceStatus(db, courseId).hasToken).toBe(false);
      setReferenceToken(db, admin, courseId, TOKEN, t0);
      setReferenceUrl(db, admin, courseId, "", t0);
      expect(referenceStatus(db, courseId).hasToken).toBe(false);
      expect(db.select().from(auditLog).where(eq(auditLog.action, "reference.token")).all().map((r) => r.meta)).toEqual([{ saved: true }, { saved: false }, { saved: true }, { saved: true }]);
    });

    it("a token saved during a check discards that check; a token the server can no longer decrypt is reported", async () => {
      const gh = fakeGithub([{ sha: "t1", files }], () => setReferenceToken(db, admin, courseId, TOKEN, t0));
      await expect(refreshReference(db, courseId, { fetch: gh.fetch }, t0)).rejects.toThrow(/link or access token changed/);
      expect(referenceTextsForTask(db, taskId)).toEqual([]);
      const key = process.env.ROSGRADER_SECRET_KEY;
      process.env.ROSGRADER_SECRET_KEY = Buffer.alloc(32, 7).toString("base64");
      try {
        await expect(refreshReference(db, courseId, { fetch: gh.fetch }, t0)).rejects.toThrow(/can't be read any more/);
      } finally {
        process.env.ROSGRADER_SECRET_KEY = key;
      }
    });
  });
});
