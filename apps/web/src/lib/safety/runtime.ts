import type { Db } from "@/lib/db/db";
import { type Env, safeMoodleCourses, safeSheetIds } from "./config";
import { getSafetyMode, type SafetyMode } from "./mode";

/**
 * What low-level clients (Moodle WS, Google Sheets) ask before every write: are we in safe mode, and which
 * sandbox targets are exempt? Injected in tests; the default reads the server environment and the process-wide
 * database. Fail closed: if the environment hands the decision to the database and none is open, the answer is safe.
 */
export interface SafetyProbe {
  (): { safe: boolean; sandboxCourses: ReadonlySet<number>; sandboxSheets: ReadonlySet<string> };
}

const globalForDb = globalThis as unknown as { rosgraderDb?: Db };

export function resolveSafety(env: Env = process.env, db: Pick<Db, "select"> | undefined = globalForDb.rosgraderDb): SafetyMode {
  if (!db) return { mode: "safe", forcedByEnv: env.ROSGRADER_SAFE_MODE?.trim() !== "0" };
  return getSafetyMode(db, env);
}

export const defaultSafetyProbe: SafetyProbe = () => ({
  safe: resolveSafety().mode === "safe",
  sandboxCourses: safeMoodleCourses(),
  sandboxSheets: safeSheetIds(),
});

/** A probe for tests that want a fixed answer. */
export function fixedSafety(safe: boolean, sandbox: { courses?: number[]; sheets?: string[] } = {}): SafetyProbe {
  return () => ({ safe, sandboxCourses: new Set(sandbox.courses ?? []), sandboxSheets: new Set(sandbox.sheets ?? []) });
}
