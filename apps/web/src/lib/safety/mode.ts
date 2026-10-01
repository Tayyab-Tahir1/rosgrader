import { and, count, eq, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { appSettings, grades, mailOutbox, users } from "@/lib/db/schema";
import { type Env, envForcesSafe } from "./config";

export type SafetyModeName = "safe" | "live";
export interface SafetyMode {
  mode: SafetyModeName;
  /** The server's environment forces safe mode; nothing in the app can change it. */
  forcedByEnv: boolean;
}

export const MODE_KEY = "safety.mode";

/**
 * Mode resolution: env unset or ≠ "0" → safe, forced. Env "0" → the admin-editable setting, which defaults to safe
 * (a missing or unreadable value is safe too).
 */
export function getSafetyMode(db: Pick<Db, "select">, env: Env = process.env): SafetyMode {
  if (envForcesSafe(env)) return { mode: "safe", forcedByEnv: true };
  const row = db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, MODE_KEY)).get();
  return { mode: row?.value === "live" ? "live" : "safe", forcedByEnv: false };
}

export interface SafetyOverview extends SafetyMode {
  testGrades: number;
  suppressedMails: number;
  /** Who switched the mode last, and when (null: never switched). */
  lastSwitch: { by: string | null; at: Date; to: SafetyModeName } | null;
}

export function countTestGrades(db: Pick<Db, "select">): number {
  const [row] = db
    .select({ n: count() })
    .from(grades)
    .where(and(eq(grades.isTest, true), eq(grades.isCurrent, true), isNull(grades.discardedAt)))
    .all();
  return row?.n ?? 0;
}

export function countSuppressedMails(db: Pick<Db, "select">): number {
  const [row] = db.select({ n: count() }).from(mailOutbox).where(eq(mailOutbox.status, "suppressed")).all();
  return row?.n ?? 0;
}

export function safetyOverview(db: Pick<Db, "select">, env: Env = process.env): SafetyOverview {
  const mode = getSafetyMode(db, env);
  const row = db
    .select({ value: appSettings.value, at: appSettings.updatedAt, by: users.fullName })
    .from(appSettings)
    .leftJoin(users, eq(users.id, appSettings.updatedBy))
    .where(eq(appSettings.key, MODE_KEY))
    .get();
  return {
    ...mode,
    testGrades: countTestGrades(db),
    suppressedMails: countSuppressedMails(db),
    lastSwitch: row ? { by: row.by, at: row.at, to: row.value === "live" ? "live" : "safe" } : null,
  };
}

function writeMode(tx: Pick<Db, "insert">, actor: Actor, mode: SafetyModeName, now: Date) {
  tx.insert(appSettings)
    .values({ key: MODE_KEY, value: mode, updatedBy: actor.id, updatedAt: now })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: mode, updatedBy: actor.id, updatedAt: now } })
    .run();
}

export interface GoLiveInput {
  /** Must be exactly "LIVE". */
  confirm: string;
  /** Soft-delete every test grade (default in the UI). */
  discardTestGrades: boolean;
}

export interface GoLiveResult {
  discarded: number;
  testGradesKept: number;
  suppressedMails: number;
}

/**
 * Switch to live. Admin-only; refused while the environment forces safe mode and without the typed confirmation.
 * Test grades are soft-deleted (they stop being current, so those students are open for real grading) when asked;
 * either way they are never published or appended. Audited with the counts.
 */
export function goLive(db: Db, actor: Actor, input: GoLiveInput, env: Env = process.env, now: Date = new Date()): GoLiveResult {
  return db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const current = getSafetyMode(tx, env);
      if (current.forcedByEnv) {
        throw new DomainError("safe_mode_forced", "The server forces safe mode (ROSGRADER_SAFE_MODE is not 0). Change the server configuration to go live.");
      }
      if (input.confirm !== "LIVE") throw new DomainError("confirm_required", "Type LIVE to confirm.");
      if (current.mode === "live") throw new DomainError("already_live", "The app is already live.");
      const testGrades = countTestGrades(tx);
      let discarded = 0;
      if (input.discardTestGrades) {
        discarded = tx
          .update(grades)
          .set({ isCurrent: false, discardedAt: now })
          .where(and(eq(grades.isTest, true), eq(grades.isCurrent, true), isNull(grades.discardedAt)))
          .returning({ id: grades.id })
          .all().length;
        if (discarded > 0) audit(tx, { actorId: actor.id, action: "safety.discard_test_grades", meta: { count: discarded } }, now);
      }
      const result = { discarded, testGradesKept: testGrades - discarded, suppressedMails: countSuppressedMails(tx) };
      writeMode(tx, actor, "live", now);
      audit(tx, { actorId: actor.id, action: "safety.go_live", meta: { ...result, discardTestGrades: input.discardTestGrades } }, now);
      return result;
    },
    { behavior: "immediate" },
  );
}

/** Back to safe: one click, audited. Refused only when the environment forces safe (already safe then). */
export function goSafe(db: Db, actor: Actor, env: Env = process.env, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const current = getSafetyMode(tx, env);
      if (current.forcedByEnv) throw new DomainError("safe_mode_forced", "The server forces safe mode already.");
      if (current.mode === "safe") return;
      writeMode(tx, actor, "safe", now);
      audit(tx, { actorId: actor.id, action: "safety.go_safe" }, now);
    },
    { behavior: "immediate" },
  );
}
