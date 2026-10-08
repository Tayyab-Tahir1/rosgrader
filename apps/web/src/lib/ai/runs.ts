import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/lib/db/db";
import { aiRuns } from "@/lib/db/schema";
import type { StoredAiRun } from "./run-types";

/**
 * S40: the AI run kept per task, student and grader. The review page shows it again on reopening; a new analysis of
 * the student's work (a resubmission, or a fresh run of the checker) — or, on a task without checks, a new submission
 * version, and a new grading sheet or changed reference files (S41) — makes it stale, so the next open asks again.
 */
export interface AiRunKey {
  taskId: number;
  studentId: number;
  userId: number;
}

export interface KeptAiRun {
  result: StoredAiRun;
  /** What the run was made from (`aiRunVersion` in lib/ai/gather). */
  version: string;
  createdAt: Date;
}

const storedSchema = z.object({
  suggestions: z.array(z.object({ key: z.string(), title: z.string(), option: z.string(), confidence: z.number(), reason: z.string() })),
  rejected: z.number(),
  notes: z.array(z.string()),
  provider: z.string(),
  model: z.string(),
  imagesSent: z.number(),
});

/** The kept run when it was made from the current `version` and is readable, else null. */
export function currentAiRun(db: Db, key: AiRunKey, version: string): KeptAiRun | null {
  const row = db
    .select()
    .from(aiRuns)
    .where(and(eq(aiRuns.taskId, key.taskId), eq(aiRuns.studentId, key.studentId), eq(aiRuns.userId, key.userId)))
    .get();
  if (!row || row.version !== version) return null;
  // a row written by another version of the app that no longer reads is treated as no run (the next one replaces it)
  const result = storedSchema.safeParse(row.result);
  return result.success ? { result: result.data, version: row.version, createdAt: row.createdAt } : null;
}

/** Keep `result` as the grader's run for the student (replacing an earlier one). */
export function keepAiRun(db: Db, key: AiRunKey, made: { version: string; analysisRunId: number }, result: StoredAiRun, now: Date = new Date()): KeptAiRun {
  db.insert(aiRuns)
    .values({ ...key, ...made, result, createdAt: now })
    .onConflictDoUpdate({ target: [aiRuns.taskId, aiRuns.studentId, aiRuns.userId], set: { ...made, result, createdAt: now } })
    .run();
  return { result, version: made.version, createdAt: now };
}

const inFlight = new Map<string, Promise<unknown>>();

/**
 * One run at a time per task, student, grader and lane ("auto" — the first-open run, "manual" — Run again): a second
 * caller (a second tab, a remount, a double click) waits for the first and gets its answer instead of paying for
 * another request.
 */
export function onceAtATime<T>(key: AiRunKey, run: () => Promise<T>, lane: "auto" | "manual" = "auto"): Promise<T> {
  const id = `${key.taskId}:${key.studentId}:${key.userId}:${lane}`;
  const running = inFlight.get(id);
  if (running) return running as Promise<T>;
  const p = run().finally(() => inFlight.delete(id));
  inFlight.set(id, p);
  return p;
}

/** A kept run as the panel shows it. */
export function keptView(kept: KeptAiRun): StoredAiRun & { ranAt: string } {
  return { ...kept.result, ranAt: kept.createdAt.toISOString() };
}

/** A failed automatic run isn't retried on its own for this long (per student, grader and version); Run again is. */
export const AUTO_RETRY_AFTER_MS = 60 * 60 * 1000;

const autoFailures = new Map<string, { at: number; message: string }>();
const failureId = (key: AiRunKey, version: string) => `${key.taskId}:${key.studentId}:${key.userId}:${version}`;

/** Remember that the automatic run failed, so reopening the student doesn't spend another request on it. */
export function rememberAutoFailure(key: AiRunKey, version: string, message: string, now: Date = new Date()): void {
  for (const [id, f] of autoFailures) if (now.getTime() - f.at >= AUTO_RETRY_AFTER_MS) autoFailures.delete(id);
  autoFailures.set(failureId(key, version), { at: now.getTime(), message });
}

/** The message of a recent failed automatic run for this version, else null. */
export function recentAutoFailure(key: AiRunKey, version: string, now: Date = new Date()): string | null {
  const f = autoFailures.get(failureId(key, version));
  return f && now.getTime() - f.at < AUTO_RETRY_AFTER_MS ? f.message : null;
}
