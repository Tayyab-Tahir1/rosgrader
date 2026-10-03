import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/** A lock dir whose `state` is still missing this long after it was created belongs to a process that died in between. */
const UNWRITTEN_STATE_MS = 10_000;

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

/** Wall-clock milliseconds; injectable so tests with a faked `Date` compare lock ages on one clock. */
export type LockClock = () => number;

type Taken = { token: string } | "busy" | "error";

/**
 * `shared/cleanup.lock` is a directory (like the CLI's `update.lock`), created atomically, with `state` = `pid=N`,
 * `start=` (the process start time, so a reused pid is not mistaken for the owner) and a random `token`. The CLI refuses
 * to start while it holds a live owner; we refuse while `update.lock` exists. Each side creates its own lock before
 * checking the other's, so they can never both proceed. A lock left by a dead process is taken over; one whose state is
 * not written yet counts as busy for a few seconds. Any other file-system failure (disk full, unwritable dir) is
 * "error", never a crash and never mistaken for another cleanup; a lock dir whose state we could not write is removed.
 */
async function acquire(shared: string, pid: number, clock: LockClock): Promise<Taken> {
  const lock = path.join(shared, "cleanup.lock");
  try {
    await mkdir(shared, { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await mkdir(lock);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const state = await readFile(path.join(lock, "state"), "utf8").catch(() => "");
        const owner = Number(/^pid=(\d+)$/m.exec(state)?.[1] ?? 0);
        if (owner && alive(owner, /^start=(\d+)$/m.exec(state)?.[1] ?? null)) return "busy";
        if (!owner) {
          const born = (await stat(lock).catch(() => null))?.mtimeMs ?? 0;
          if (clock() - born < UNWRITTEN_STATE_MS) return "busy";
        }
        await rm(lock, { recursive: true, force: true });
        continue;
      }
      const token = randomBytes(16).toString("hex");
      const start = procStartTime(pid);
      try {
        await writeFile(path.join(lock, "state"), `pid=${pid}\n${start === null ? "" : `start=${start}\n`}token=${token}\nkind=cleanup\n`);
      } catch (error) {
        await rm(lock, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
      return { token };
    }
    return "busy"; // the stale lock was taken by someone else between our two attempts
  } catch (error) {
    console.error("[retention] cleanup lock:", error instanceof Error ? error.message : error);
    return "error";
  }
}

/** Remove the lock only while it is still ours (another process may have taken over a lock it thought stale). */
async function release(shared: string, token: string): Promise<void> {
  const lock = path.join(shared, "cleanup.lock");
  const state = await readFile(path.join(lock, "state"), "utf8").catch(() => "");
  if (new RegExp(`^token=${token}$`, "m").test(state)) await rm(lock, { recursive: true, force: true });
}

/** Takers in this process go one at a time, so two of them never race over the same stale lock (one queue per process,
 * also across Next.js module instances, like the other singletons). */
const globalForLock = globalThis as unknown as { rosgraderCleanupLockQueue?: Promise<unknown> };

/** busy: another cleanup holds the lock; update: the CLI is updating; error: the lock could not be created (disk full?). */
export type LockOutcome<T> = { ok: true; value: T } | { ok: false; reason: "busy" | "update" | "error" };

/** Run `fn` holding `cleanup.lock`, unless another cleanup holds it or an update is in progress. Always releases. */
export async function withCleanupLock<T>(shared: string, pid: number, fn: () => Promise<T>, clock: LockClock = Date.now): Promise<LockOutcome<T>> {
  const taking = (globalForLock.rosgraderCleanupLockQueue ?? Promise.resolve()).then(() => acquire(shared, pid, clock));
  globalForLock.rosgraderCleanupLockQueue = taking.catch(() => null);
  const taken = await taking;
  if (typeof taken === "string") return { ok: false, reason: taken };
  const { token } = taken;
  try {
    if (updateRunning(shared)) return { ok: false, reason: "update" };
    return { ok: true, value: await fn() };
  } finally {
    await release(shared, token).catch(() => undefined);
  }
}
