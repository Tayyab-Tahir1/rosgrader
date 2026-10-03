import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { procStartTime, withCleanupLock } from "./lock";

// Lets a test make the lock's `state` write fail (disk full) without touching the real disk, or delay reads at random so
// concurrent takers interleave the way separate requests do.
const fsFault = vi.hoisted(() => ({ writeFile: null as NodeJS.ErrnoException | null, jitter: false }));
const jitter = () => (fsFault.jitter ? new Promise((r) => setTimeout(r, Math.floor(Math.random() * 3))) : Promise.resolve());
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    writeFile: (...args: Parameters<typeof real.writeFile>) => (fsFault.writeFile ? Promise.reject(fsFault.writeFile) : real.writeFile(...args)),
    readFile: async (...args: Parameters<typeof real.readFile>) => {
      await jitter();
      return real.readFile(...args);
    },
    rm: async (...args: Parameters<typeof real.rm>) => {
      await jitter();
      return real.rm(...args);
    },
  };
});

const dirs: string[] = [];
afterEach(() => {
  fsFault.writeFile = null;
  fsFault.jitter = false;
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
function sharedDir(): string {
  const base = mkdtempSync(path.join(tmpdir(), "rg-lock-"));
  dirs.push(base);
  return path.join(base, "shared");
}
const LOCK = (shared: string) => path.join(shared, "cleanup.lock");
const plantStale = (shared: string) => {
  mkdirSync(LOCK(shared), { recursive: true });
  writeFileSync(path.join(LOCK(shared), "state"), "pid=999999\ntoken=dead\n");
};

describe("procStartTime", () => {
  it("reads field 22 even when the command name holds spaces and parentheses", () => {
    const root = mkdtempSync(path.join(tmpdir(), "rg-proc-"));
    dirs.push(root);
    mkdirSync(path.join(root, "4242"));
    // pid (comm) state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime cutime cstime priority nice threads itrealvalue starttime …
    writeFileSync(path.join(root, "4242", "stat"), "4242 (next (server) x) S 1 4242 4242 0 -1 4194560 100 0 0 0 5 3 0 0 20 0 11 0 987654 1234 56\n");
    expect(procStartTime(4242, root)).toBe("987654");
    expect(procStartTime(4243, root)).toBeNull();
  });
});

describe("withCleanupLock", () => {
  it("a lock taken over by someone else while fn runs is never removed by our release (token)", async () => {
    const shared = sharedDir();
    const outcome = await withCleanupLock(shared, process.pid, async () => {
      writeFileSync(path.join(LOCK(shared), "state"), "pid=1\ntoken=someone-else\n");
      return "done";
    });
    expect(outcome).toEqual({ ok: true, value: "done" });
    expect(readFileSync(path.join(LOCK(shared), "state"), "utf8")).toBe("pid=1\ntoken=someone-else\n");
  });

  for (const n of [2, 3]) {
    it(`a stale lock raced by ${n} takers, many rounds: exactly one wins each round, none overlap`, async () => {
      const shared = sharedDir();
      fsFault.jitter = true;
      for (let round = 0; round < 120; round++) {
        plantStale(shared);
        let inside = 0;
        let most = 0;
        // the winner holds the lock until every other taker has answered (or 200 ms pass), so all of them contend
        let losers = 0;
        let open: () => void = () => undefined;
        const gate = new Promise<void>((r) => {
          open = r;
          setTimeout(r, 200);
        });
        const take = async () => {
          const o = await withCleanupLock(shared, process.pid, async () => {
            inside += 1;
            most = Math.max(most, inside);
            await gate;
            inside -= 1;
          });
          if (!o.ok && ++losers === n - 1) open();
          return o;
        };
        const outcomes = await Promise.all(Array.from({ length: n }, take));
        expect(outcomes.filter((o) => o.ok), `round ${round}`).toHaveLength(1);
        expect(most, `round ${round}`).toBe(1);
        expect(existsSync(LOCK(shared)), `round ${round}`).toBe(false);
      }
    });
  }

  it("a live lock is busy", async () => {
    const shared = sharedDir();
    mkdirSync(LOCK(shared), { recursive: true });
    writeFileSync(path.join(LOCK(shared), "state"), `pid=${process.pid}\ntoken=other\n`);
    const fn = vi.fn();
    expect(await withCleanupLock(shared, process.pid, fn)).toEqual({ ok: false, reason: "busy" });
    expect(fn).not.toHaveBeenCalled();
  });

  it("an unexpected file-system error is an error, not 'busy', and never throws", async () => {
    const base = sharedDir();
    mkdirSync(path.dirname(base), { recursive: true });
    writeFileSync(base, "a file where the shared dir should be");
    const fn = vi.fn();
    expect(await withCleanupLock(path.join(base, "shared"), process.pid, fn)).toEqual({ ok: false, reason: "error" });
    expect(fn).not.toHaveBeenCalled();
  });

  it("a failed state write (disk full) is an error and removes the lock dir it just created", async () => {
    const shared = sharedDir();
    fsFault.writeFile = Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    const fn = vi.fn();
    expect(await withCleanupLock(shared, process.pid, fn)).toEqual({ ok: false, reason: "error" });
    expect(fn).not.toHaveBeenCalled();
    expect(existsSync(LOCK(shared))).toBe(false);
    fsFault.writeFile = null;
    expect(await withCleanupLock(shared, process.pid, async () => "next")).toEqual({ ok: true, value: "next" });
  });
});
