import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** What bsdtar is started with, without running it: execFile is replaced (the real runs are in archive-extract.test). */
const spawned = vi.hoisted(() => ({
  calls: [] as { cmd: string; args: string[]; env: NodeJS.ProcessEnv | undefined }[],
  answer: ((): { error: Error | null; stdout: string; stderr: string } => ({ error: null, stdout: "", stderr: "" })) as (args: string[]) => { error: Error | null; stdout: string; stderr: string },
}));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFile: (cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv }, cb: (e: Error | null, out: string, err: string) => void) => {
    spawned.calls.push({ cmd, args, env: opts.env });
    const r = spawned.answer(args);
    setImmediate(() => cb(r.error, r.stdout, r.stderr));
    return { kill: () => true };
  },
}));

const { SPAWN_ENV, prepareArchiveView } = await import("./archive-extract");

const FIXTURES = path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures");
const tools = { bsdtar: "/usr/bin/bsdtar", bwrap: null, prlimit: null };
let dataDir: string;
let file: { name: string; path: string };

beforeEach(() => {
  spawned.calls = [];
  dataDir = mkdtempSync(path.join(tmpdir(), "rg-spawn-"));
  const dir = path.join(dataDir, "submissions", "1", "2", "v");
  mkdirSync(dir, { recursive: true });
  file = { name: "ok.rar", path: path.join(dir, "ok.rar") };
  copyFileSync(path.join(FIXTURES, "ok.rar"), file.path);
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe("how bsdtar is started", () => {
  it("with exactly SPAWN_ENV — nothing of the app's environment", async () => {
    process.env.ROSGRADER_SECRET_KEY = "synthetic-secret-for-this-test";
    spawned.answer = () => ({ error: Object.assign(new Error("exit 1"), { code: 1 }), stdout: "", stderr: "bsdtar: Damaged archive\n" });
    await prepareArchiveView(file, { dataDir, tools });
    expect(spawned.calls.length).toBeGreaterThan(0);
    for (const c of spawned.calls) {
      expect(c.cmd).toBe("/usr/bin/bsdtar");
      expect(c.env).toEqual(SPAWN_ENV);
      expect(Object.values(c.env ?? {})).not.toContain("synthetic-secret-for-this-test");
    }
  });

  it("a failure is logged with stderr capped at 500 characters", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    spawned.answer = () => ({ error: Object.assign(new Error("exit 1"), { code: 1 }), stdout: "", stderr: `bsdtar: ${"x".repeat(5000)}\n` });
    expect(await prepareArchiveView(file, { dataDir, tools })).toMatchObject({ state: "refused", code: "unreadable" });
    const entry = log.mock.calls.find((c) => c[0] === "archive view: bsdtar failed")?.[1] as { archive: string; stage: string; reason: string; stderr: string };
    expect(entry).toMatchObject({ archive: "ok.rar", stage: "list", reason: "failed" });
    expect(entry.stderr).toHaveLength(500);
  });

  it("a listing it does not understand is logged, and refused as unreadable", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    spawned.answer = (args) => ({ error: null, stdout: args.includes("-tv") ? "nonsense line\n" : "pkg/a.py\n", stderr: "" });
    expect(await prepareArchiveView(file, { dataDir, tools })).toMatchObject({ state: "refused", code: "unreadable" });
    expect(log).toHaveBeenCalledWith("archive view: listing not understood", { archive: "ok.rar" });
  });
});
