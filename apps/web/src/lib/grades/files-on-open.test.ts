import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirmRotation } from "@/lib/allocation/drops";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, analysisRuns, courses, students, submissions, tasks } from "@/lib/db/schema";
import { findArchiveTools } from "@/lib/files/archive-extract";
import { submissionDir } from "@/lib/files/paths";
import { MoodleClient } from "@/lib/moodle/client";
import { memoryDb, testEnv } from "@/test/helpers";
import { type Analyser, ARCHIVE_PENDING_MESSAGE, ARCHIVE_UNAVAILABLE_MESSAGE, cachedSubmission, checkerInput, ensureAnalysis, ensureSubmissionFiles, MOODLE_AUTH_MESSAGE, NO_MOODLE_ACCESS_MESSAGE, viewableSubmission } from "./analysis";

const REPORT = { schema_version: "1", status: "ok", task_id: "task-2", checks: [], rubric: [], similarity: [], summary_markdown: "" };
const BASE = "https://moodle.example.test";
const FIXTURES = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "files", "fixtures");
const tools = findArchiveTools({ production: false });

async function zipWithRoot(root: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(`${root}/package.xml`, "<package/>");
  zip.file(`${root}/${root}/node.py`, "print('synthetic')\n");
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("solution files on open (S18)", () => {
  let db: Db;
  let dataDir: string;
  let served: Map<string, Buffer>;
  let moodleCalls: number;
  let checks: { taskId: string; submissionPath: string }[];
  let checker: Analyser;
  const moodle = () =>
    new MoodleClient({
      baseUrl: BASE,
      fetch: async (url) => {
        moodleCalls++;
        const name = decodeURIComponent(new URL(String(url)).pathname.split("/").pop() ?? "");
        const body = served.get(name);
        return body ? new Response(new Uint8Array(body), { headers: { "content-type": "application/octet-stream", "content-length": String(body.length) } }) : new Response("missing", { status: 404 });
      },
    });

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    dataDir = mkdtempSync(path.join(tmpdir(), "rg-open-"));
    served = new Map();
    moodleCalls = 0;
    checks = [];
    checker = { analyse: async (req) => (checks.push(req), REPORT as never) };
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  /** A task WITHOUT a spec; each student's file is served by the fake Moodle. */
  async function world(opts: { files?: (studentId: number) => { name: string; body: Buffer } } = {}) {
    const admin = makeUser(db, "admin", "Admin", "a@example.test");
    const g = makeUser(db, "grader", "Grader", "g@example.test");
    const h = makeUser(db, "grader", "Other", "h@example.test");
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 2", 2, null);
    const s = makeStudents(db, course.id, 3, 0);
    const subs = [];
    for (const st of s) {
      const sub = makeSubmission(db, t.id, st.id);
      const file = opts.files?.(st.id) ?? { name: `ias0220_${st.id}.zip`, body: await zipWithRoot(`pkg_${st.id}`) };
      served.set(file.name, file.body);
      const files = [{ name: file.name, size: file.body.length, mime: "application/octet-stream", url: `${BASE}/webservice/pluginfile.php/1/assignsubmission_file/submission_files/${sub.id}/${file.name}` }];
      db.update(submissions).set({ files }).where(eq(submissions.id, sub.id)).run();
      subs.push({ ...sub, files });
    }
    makeAllocation(db, t.id, s[0].id, g.id);
    return { admin: { id: admin.id, role: "admin" as const }, g: { id: g.id, role: "grader" as const }, h: { id: h.id, role: "grader" as const }, t, s, subs };
  }
  const deps = (token: string | null = "synthetic-token") => ({ db, moodle: moodle(), checker, dataDir, archiveTools: tools, access: () => (token ? { token } : null) });
  const cachedFile = (w: Awaited<ReturnType<typeof world>>, i: number) =>
    path.join(submissionDir(dataDir, w.t.id, w.s[i].moodleUserId!, w.subs[i].versionHash!), w.subs[i].files[0].name);

  it("a task without a spec still downloads on analysis, and says so instead of failing", async () => {
    const w = await world();
    const r = await ensureAnalysis(deps(), w.g, w.t.id, w.s[0].id, "synthetic-token");
    expect(r).toEqual({ state: "no_spec" });
    expect(readFileSync(cachedFile(w, 0)).length).toBe(w.subs[0].files[0].size);
    expect(checks).toEqual([]);
    expect(db.select().from(analysisRuns).all()).toEqual([]);
  });

  it("downloads on open for the allocated grader and for a view-only admin, without marking anything opened", async () => {
    const w = await world();
    expect(await ensureSubmissionFiles(deps(), w.admin, w.t.id, w.s[1].id)).toMatchObject({ state: "ready" });
    expect(await ensureSubmissionFiles(deps(), w.g, w.t.id, w.s[0].id)).toMatchObject({ state: "ready" });
    expect(moodleCalls).toBe(2);
    expect(db.select().from(allocations).all().every((a) => a.openedAt === null)).toBe(true);
    // cached now: no second download
    expect(await ensureSubmissionFiles(deps(), w.g, w.t.id, w.s[0].id)).toMatchObject({ state: "ready" });
    expect(moodleCalls).toBe(2);
  });

  it("refuses a grader the student is not allocated to; history viewers get only what is cached", async () => {
    const w = await world();
    await expect(ensureSubmissionFiles(deps(), w.h, w.t.id, w.s[0].id)).rejects.toThrow(AccessDeniedError);
    makeGrade(db, w.t.id, w.s[2].id, w.h.id, 5);
    await expect(ensureSubmissionFiles(deps(), w.h, w.t.id, w.s[2].id)).rejects.toThrow(DomainError);
    expect(moodleCalls).toBe(0);
    await ensureSubmissionFiles(deps(), w.admin, w.t.id, w.s[2].id);
    expect(await ensureSubmissionFiles(deps(), w.h, w.t.id, w.s[2].id)).toMatchObject({ state: "ready" });
    expect(moodleCalls).toBe(1);
  });

  it("keeps the existing no-access / expired-access / fetch-error messages", async () => {
    const w = await world();
    expect(await ensureSubmissionFiles(deps(null), w.admin, w.t.id, w.s[0].id)).toEqual({ state: "failed", message: NO_MOODLE_ACCESS_MESSAGE, reason: "no_moodle_access" });
    expect(moodleCalls).toBe(0);
    const refusing = new MoodleClient({ baseUrl: BASE, fetch: async () => Response.json({ exception: "moodle_exception", errorcode: "invalidtoken", message: "Invalid token" }) });
    expect(await ensureSubmissionFiles({ ...deps(), moodle: refusing }, w.admin, w.t.id, w.s[0].id)).toEqual({ state: "failed", message: MOODLE_AUTH_MESSAGE, reason: "moodle_auth" });
    served.clear();
    expect(await ensureSubmissionFiles(deps(), w.admin, w.t.id, w.s[0].id)).toMatchObject({ state: "failed", message: expect.stringMatching(/^Could not fetch the submission from Moodle/) });
  });

  it("saves the code from the package root with source `package`, and a conflict does not overwrite", async () => {
    const w = await world({ files: (id) => ({ name: `submission_${id}.zip`, body: Buffer.alloc(0) }) });
    for (const [i, root] of [[0, "ias0220_900101"], [1, "ias0220_900003"]] as const) {
      const body = await zipWithRoot(root);
      const name = w.subs[i].files[0].name;
      served.set(name, body);
      db.update(submissions).set({ files: [{ ...w.subs[i].files[0], size: body.length }] }).where(eq(submissions.id, w.subs[i].id)).run();
    }
    db.update(students).set({ code: null, codeSource: null }).where(eq(students.id, w.s[0].id)).run();
    db.update(students).set({ code: null, codeSource: null }).where(eq(students.id, w.s[1].id)).run();
    await ensureSubmissionFiles(deps(), w.admin, w.t.id, w.s[0].id);
    expect(db.select().from(students).where(eq(students.id, w.s[0].id)).get()).toMatchObject({ code: "900101", codeSource: "package" });
    // 900003 already belongs to the third student (from Moodle): noted as a conflict, never assigned twice
    await ensureSubmissionFiles(deps(), w.admin, w.t.id, w.s[1].id);
    const second = db.select().from(students).where(eq(students.id, w.s[1].id)).get()!;
    expect(second).toMatchObject({ code: null, codeSource: null });
    expect(second.codeConflict).toMatch(/900003 \(package\) is already assigned to another student/);
  });

  it("saves the checker's detected code after an analysis, below Moodle's", async () => {
    const w = await world();
    db.update(tasks).set({ specId: "task-2" }).where(eq(tasks.id, w.t.id)).run();
    checker = { analyse: async (req) => (checks.push(req), { ...REPORT, submission: { detected_student_code: "900777", package_name: "pkg", flags: [] } }) as never };
    db.update(students).set({ code: null, codeSource: null }).where(eq(students.id, w.s[0].id)).run();
    expect(await ensureAnalysis(deps(), w.g, w.t.id, w.s[0].id, "synthetic-token")).toMatchObject({ state: "done" });
    expect(db.select().from(students).where(eq(students.id, w.s[0].id)).get()).toMatchObject({ code: "900777", codeSource: "package" });
    // a Moodle code wins over the package
    expect(db.select().from(students).where(eq(students.id, w.s[1].id)).get()).toMatchObject({ codeSource: "moodle" });
  });

  it.skipIf(!tools)(`a .rar is opened on download and the checker gets its view zip${tools ? "" : " (SKIPPED: no bsdtar)"}`, async () => {
    const rar = readFileSync(path.join(FIXTURES, "ok.rar"));
    const w = await world({ files: (id) => ({ name: `solution_${id}.rar`, body: rar }) });
    const r = await ensureSubmissionFiles(deps(), w.g, w.t.id, w.s[0].id);
    expect(r).toMatchObject({ state: "ready", notes: [] });
    expect(db.select().from(students).where(eq(students.id, w.s[0].id)).get()).toMatchObject({ codeSource: "moodle" });
    // the viewer reads the view zip; "Download original" still gets the student's .rar
    const view = path.join(path.dirname(cachedFile(w, 0)), ".rosgrader", `${w.subs[0].files[0].name}.view.zip`);
    expect((await viewableSubmission(db, dataDir, w.t.id, w.s[0].id, tools))?.source.files).toEqual([{ name: w.subs[0].files[0].name, path: view, zip: true }]);
    expect((await cachedSubmission(db, dataDir, w.t.id, w.s[0].id))?.files[0].path).toBe(cachedFile(w, 0));
    db.update(tasks).set({ specId: "task-2" }).where(eq(tasks.id, w.t.id)).run();
    await ensureAnalysis(deps(), w.g, w.t.id, w.s[0].id, "synthetic-token");
    expect(checks[0].submissionPath).toBe(view);
  });

  it.skipIf(!tools)("several files reach the checker as a clean dir of the student's own files, a .rar as its view zip", async () => {
    const w = await world();
    const rar = readFileSync(path.join(FIXTURES, "ok.rar"));
    const notes = Buffer.from("synthetic notes\n");
    // the student also submitted a file named like our view: it is theirs, and goes to the checker as such
    const own = Buffer.from("student's own file\n");
    const files = [
      { name: "solution.rar", body: rar },
      { name: "notes.txt", body: notes },
      { name: "solution.rar.view.zip", body: own },
    ];
    for (const f of files) served.set(f.name, f.body);
    db.update(submissions)
      .set({ files: files.map((f) => ({ name: f.name, size: f.body.length, mime: "application/octet-stream", url: `${BASE}/webservice/pluginfile.php/1/x/${f.name}` })) })
      .where(eq(submissions.id, w.subs[0].id))
      .run();
    db.update(tasks).set({ specId: "task-2" }).where(eq(tasks.id, w.t.id)).run();
    let seen: string[] = [];
    checker = {
      analyse: async (req) => {
        checks.push(req);
        seen = readdirSync(req.submissionPath).sort();
        return REPORT as never;
      },
    };
    expect(await ensureAnalysis(deps(), w.g, w.t.id, w.s[0].id, "synthetic-token")).toMatchObject({ state: "done" });
    expect(seen).toEqual(["notes.txt", "solution.rar.view.zip", "solution.rar.zip"]);
    expect(path.relative(dataDir, checks[0].submissionPath)).toMatch(/^tmp\/checker-/);
    expect(existsSync(checks[0].submissionPath)).toBe(false);
    // the student's own solution.rar.view.zip is not the view: the checker's solution.rar.zip is our repack
    expect(readFileSync(path.join(path.dirname(cachedFile(w, 0)), "solution.rar.view.zip"), "utf8")).toBe("student's own file\n");
  });

  it.skipIf(!tools)("a student's own solution.rar.zip next to solution.rar: both stay byte-identical, the checker gets 3 inputs", async () => {
    const w = await world();
    const rar = readFileSync(path.join(FIXTURES, "ok.rar"));
    const ownZip = await zipWithRoot("students_own_zip");
    const files = [
      { name: "solution.rar", body: rar },
      { name: "solution.rar.zip", body: ownZip },
      { name: "notes.txt", body: Buffer.from("synthetic notes\n") },
    ];
    for (const f of files) served.set(f.name, f.body);
    db.update(submissions)
      .set({ files: files.map((f) => ({ name: f.name, size: f.body.length, mime: "application/octet-stream", url: `${BASE}/webservice/pluginfile.php/1/x/${f.name}` })) })
      .where(eq(submissions.id, w.subs[0].id))
      .run();
    db.update(tasks).set({ specId: "task-2" }).where(eq(tasks.id, w.t.id)).run();
    let seen: { name: string; bytes: Buffer }[] = [];
    checker = {
      analyse: async (req) => {
        checks.push(req);
        seen = readdirSync(req.submissionPath).sort().map((name) => ({ name, bytes: readFileSync(path.join(req.submissionPath, name)) }));
        return REPORT as never;
      },
    };
    expect(await ensureAnalysis(deps(), w.g, w.t.id, w.s[0].id, "synthetic-token")).toMatchObject({ state: "done" });
    const versionDir = path.dirname(cachedFile(w, 0));
    // the cached originals are untouched
    expect(readFileSync(path.join(versionDir, "solution.rar")).equals(rar)).toBe(true);
    expect(readFileSync(path.join(versionDir, "solution.rar.zip")).equals(ownZip)).toBe(true);
    // our view is our repack, not the student's zip
    const view = readFileSync(path.join(versionDir, ".rosgrader", "solution.rar.view.zip"));
    expect(Object.keys((await JSZip.loadAsync(view)).files)).toContain("ias0220_900001/package.xml");
    // three distinct inputs: the student's zip under its own name, the view under a de-duplicated one
    expect(seen.map((f) => f.name)).toEqual(["notes.txt", "solution.rar-2.zip", "solution.rar.zip"]);
    expect(seen.find((f) => f.name === "solution.rar.zip")!.bytes.equals(ownZip)).toBe(true);
    expect(seen.find((f) => f.name === "solution.rar-2.zip")!.bytes.equals(view)).toBe(true);
  });

  it("a checker input that cannot be built is removed again", async () => {
    const good = path.join(dataDir, "good.txt");
    writeFileSync(good, "x");
    await expect(checkerInput(dataDir, [{ name: "good.txt", path: good }, { name: "gone.txt", path: path.join(dataDir, "gone.txt") }])).rejects.toThrow(/ENOENT/);
    expect(readdirSync(path.join(dataDir, "tmp"))).toEqual([]);
  });

  it("while an archive backs off after a transient failure, no analysis is stored — the next open runs it", async () => {
    const rar = readFileSync(path.join(FIXTURES, "ok.rar"));
    const w = await world({ files: (id) => ({ name: `solution_${id}.rar`, body: rar }) });
    db.update(tasks).set({ specId: "task-2" }).where(eq(tasks.id, w.t.id)).run();
    // a bsdtar that always fails, like a sandbox that does not start
    const broken = { bsdtar: "/usr/bin/false", bwrap: null, prlimit: null };
    const r = await ensureAnalysis({ ...deps(), archiveTools: broken }, w.g, w.t.id, w.s[0].id, "synthetic-token");
    expect(r).toEqual({ state: "failed", runId: null, message: ARCHIVE_PENDING_MESSAGE });
    expect(checks).toEqual([]);
    expect(db.select().from(analysisRuns).all()).toEqual([]);
  });

  it("without archive tools (unavailable), an archive's raw bytes are never analysed and stored as done", async () => {
    const rar = readFileSync(path.join(FIXTURES, "ok.rar"));
    const w = await world({ files: (id) => ({ name: `solution_${id}.rar`, body: rar }) });
    db.update(tasks).set({ specId: "task-2" }).where(eq(tasks.id, w.t.id)).run();
    const r = await ensureAnalysis({ ...deps(), archiveTools: null }, w.g, w.t.id, w.s[0].id, "synthetic-token");
    // not "right now": nothing changes until an admin installs the tools
    expect(r).toEqual({ state: "failed", runId: null, message: ARCHIVE_UNAVAILABLE_MESSAGE });
    expect(ARCHIVE_UNAVAILABLE_MESSAGE).toMatch(/^Archive viewing isn't available on this server/);
    expect(checks).toEqual([]);
    expect(db.select().from(analysisRuns).all()).toEqual([]);
  });

  it("readiness comes from the prepare step, not a second clock read after the back-off has run out", async () => {
    const rar = readFileSync(path.join(FIXTURES, "ok.rar"));
    const w = await world({ files: (id) => ({ name: `solution_${id}.rar`, body: rar }) });
    db.update(tasks).set({ specId: "task-2" }).where(eq(tasks.id, w.t.id)).run();
    // every clock read is ten minutes after the previous one: a back-off set while preparing is over by the next read
    let clock = Date.parse("2026-10-03T08:00:00Z");
    const now = vi.spyOn(Date, "now").mockImplementation(() => (clock += 10 * 60_000));
    try {
      const broken = { bsdtar: "/usr/bin/false", bwrap: null, prlimit: null };
      const r = await ensureAnalysis({ ...deps(), archiveTools: broken }, w.g, w.t.id, w.s[0].id, "synthetic-token");
      expect(r).toEqual({ state: "failed", runId: null, message: ARCHIVE_PENDING_MESSAGE });
    } finally {
      now.mockRestore();
    }
    expect(checks).toEqual([]);
    expect(db.select().from(analysisRuns).all()).toEqual([]);
  });

  it("an archived course still serves a file cached before S23 under its old (RLM) name, without Moodle", async () => {
    const w = await world({ files: (id) => ({ name: `report‏_${id}.py`, body: Buffer.from("print('synthetic')\n") }) });
    const legacy = cachedFile(w, 0); // the name the file was cached under before S23 (it keeps the RLM)
    mkdirSync(path.dirname(legacy), { recursive: true });
    writeFileSync(legacy, "print('synthetic')\n");
    db.update(courses).set({ status: "archived" }).run();
    for (const d of [deps(), deps(null)]) {
      const r = await ensureSubmissionFiles(d, w.g, w.t.id, w.s[0].id);
      expect(r).toMatchObject({ state: "ready" });
    }
    expect(moodleCalls).toBe(0);
    expect(readdirSync(path.dirname(legacy)).filter((n) => !n.startsWith("."))).toEqual([`report_${w.s[0].id}.py`]);
  });

  it("a grader who graded this student before must confirm before anything is downloaded", async () => {
    const w = await world();
    const t1 = makeTask(db, w.t.courseId!, "Task 1", 1, null);
    makeGrade(db, t1.id, w.s[0].id, w.g.id, 6);
    await expect(ensureSubmissionFiles(deps(), w.g, w.t.id, w.s[0].id)).rejects.toThrow(/graded this student before/);
    expect(moodleCalls).toBe(0);
    confirmRotation(db, w.g, w.t.id, w.s[0].id);
    expect(await ensureSubmissionFiles(deps(), w.g, w.t.id, w.s[0].id)).toMatchObject({ state: "ready" });
  });

  it("an unreadable package name or archive does not stop the files from showing", async () => {
    const w = await world({ files: (id) => ({ name: `notes_${id}.txt`, body: Buffer.from("synthetic notes\n") }) });
    mkdirSync(path.dirname(cachedFile(w, 0)), { recursive: true });
    writeFileSync(cachedFile(w, 0), "synthetic notes\n");
    expect(await ensureSubmissionFiles(deps(), w.g, w.t.id, w.s[0].id)).toMatchObject({ state: "ready" });
    expect(moodleCalls).toBe(0);
  });
});
