import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/** A lock dir whose `state` is still missing this long after it was created belongs to a process that died in between. */
const UNWRITTEN_STATE_MS = 10_000;

/**
 * Wall-clock milliseconds from the monotonic clock, so lock ages are compared with file mtimes on the same (real) clock
 * even while tests fake `Date`.
 */
export const realNow = (): number => performance.timeOrigin + performance.now();

/**
 * Field 22 of /proc/<pid>/stat (start time in clock ticks since boot), or null without /proc (macOS). A pid that was
 * reused by another process has a different start time. The comm field may hold spaces and ")", so parse after the
 * last ")". The CLI (deploy/bin/rosgrader) reads it the same way.
 */
export function procStartTime(pid: number, procRoot = "/proc"): string | null {
  try {
    const stat = readFileSync(path.join(procRoot, String(pid), "stat"), "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return fields[19] ?? null; // field 3 is fields[0], so field 22 is fields[19]
  } catch {
    return null;
  }
}

function alive(pid: number, start: string | null): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  if (start === null) return true;
  const now = procStartTime(pid);
  return now === null || now === start;
}

/** `shared/update.lock` exists while the `rosgrader` CLI updates, rolls back, backs up or exports (or after a crash of one). */
export const updateRunning = (shared: string): boolean => existsSync(path.join(shared, "update.lock"));

/**
 * `shared/cleanup.lock` is a directory (like the CLI's `update.lock`), created atomically, with `state` = `pid=N`. The
 * CLI refuses to start while it holds a live pid; we refuse while `update.lock` exists. Each side creates its own lock
 * before checking the other's, so they can never both proceed. A lock left by a dead process is taken over; one whose
 * state is not written yet counts as busy for a few seconds.
 */
async function acquire(shared: string, pid: number, now: number): Promise<boolean> {
  const lock = path.join(shared, "cleanup.lock");
  await mkdir(shared, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await mkdir(lock);
      const start = procStartTime(pid);
      await writeFile(path.join(lock, "state"), `pid=${pid}\n${start === null ? "" : `start=${start}\n`}kind=cleanup\n`);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const state = await readFile(path.join(lock, "state"), "utf8").catch(() => "");
      const owner = Number(/^pid=(\d+)$/m.exec(state)?.[1] ?? 0);
      if (owner && alive(owner, /^start=(\d+)$/m.exec(state)?.[1] ?? null)) return false;
      if (!owner) {
        const born = (await stat(lock).catch(() => null))?.mtimeMs ?? 0;
        if (now - born < UNWRITTEN_STATE_MS) return false;
      }
      await rm(lock, { recursive: true, force: true });
    }
  }
  return false;
}

export type LockOutcome<T> = { ok: true; value: T } | { ok: false; reason: "busy" | "update" };

/** Run `fn` holding `cleanup.lock`, unless another cleanup holds it or an update is in progress. Always releases. */
export async function withCleanupLock<T>(shared: string, pid: number, fn: () => Promise<T>): Promise<LockOutcome<T>> {
  if (!(await acquire(shared, pid, realNow()))) return { ok: false, reason: "busy" };
  try {
    if (updateRunning(shared)) return { ok: false, reason: "update" };
    return { ok: true, value: await fn() };
  } finally {
    await rm(path.join(shared, "cleanup.lock"), { recursive: true, force: true });
  }
}
