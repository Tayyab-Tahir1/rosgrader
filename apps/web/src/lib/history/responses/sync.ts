import { and, asc, count, eq, isNotNull, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courses, sheetGradings, type SheetSyncUnmatched, sheetSyncs, tasks } from "@/lib/db/schema";
import { SheetsApiError } from "@/lib/google/sheets";
import { tallinnDay } from "@/lib/notify/grade-by";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { type ParsedResponses, parseResponsesSheet, ResponsesSheetError } from "./parse";
import { computeResponsesPlan, type ResponsesApplyResult, type ResponsesPlan, rowKeyOf, writePlan } from "./plan";

/**
 * The linked responses sheet is the main way in (S26): every task with one is synced once a night (Tallinn) and on
 * demand ("Sync now"), with the same plan and writer as the upload — idempotent, matched rows only (unmatched students
 * are listed on the task, never guessed). Each run is audited; a failure is recorded on the task and retried next run.
 */

export type ReadTabs = (sheetId: string) => Promise<{ responses: unknown[][]; numeric: unknown[][] | null }>;

export interface SyncDeps {
  /** Reads both tabs through the service account; null when GOOGLE_SA_JSON is not configured. */
  readTabs: ReadTabs | null;
}

export type SyncResult = { ok: true; plan: ResponsesPlan; applied: ResponsesApplyResult["applied"] } | { ok: false; error: string };

export const NO_SERVICE_ACCOUNT = "Connect Google to read past grading: no service account is configured.";
/** Nightly runs start from this Tallinn hour and end before NIGHT_END. */
const NIGHT_START = 1;
const NIGHT_END = 6;
const MAX_UNMATCHED = 200;
const DB_BUSY = "The database was busy — the next run retries.";
const EMPTY_SHEET = "The sheet has no responses — nothing was changed.";
/** Unattended removals of at least this many rows that are also most of the sheet's rows need an admin's say-so. */
const MASS_REMOVAL_MIN = 3;

/**
 * Why this run must not remove rows unattended, or null: most of the sheet's stored rows would go (a filtered or
 * truncated sheet), or most rows could not be read at all (a reformatted Timestamp column).
 */
function massRemoval(plan: ResponsesPlan, parsed: ParsedResponses, stored: number): string | null {
  const n = plan.removals.length;
  if (n === 0) return null;
  if (parsed.skipped.length * 2 > parsed.submissions.length + parsed.skipped.length) {
    return `Most rows of the sheet could not be read (${parsed.skipped.length} skipped), so nothing was removed or changed — check the sheet's Timestamp column.`;
  }
  if (n >= MASS_REMOVAL_MIN && n * 2 > stored) {
    return `This sync would remove ${n} of ${stored} imported gradings — refused, nothing was changed. Check the sheet; if it is right, tick “Allow removing many” and Sync now.`;
  }
  return null;
}
const MAX_ERROR = 300;

const NETWORK_ERRORS = new Set(["AbortError", "TimeoutError"]);

/** A network failure (fetch rejects with TypeError; a timeout aborts), as opposed to a bug or a bad sheet. */
function isNetworkError(error: unknown): boolean {
  return error instanceof Error && (NETWORK_ERRORS.has(error.name) || (error instanceof TypeError && /fetch failed|network|socket/i.test(error.message)));
}

/** A safe, short reason for the task page, by the error's class: never a raw error from the network stack. */
function failureText(error: unknown): string {
  if (error instanceof SheetsApiError) {
    if (error.status === 403) return "The sheet is not shared with the service account (HTTP 403).";
    if (error.status === 404) return "The responses sheet was not found (HTTP 404).";
    if (error.status === 500 && /GOOGLE_SA_JSON/.test(error.message)) return NO_SERVICE_ACCOUNT;
    return `Google Sheets refused the request (HTTP ${error.status}).`;
  }
  if (error instanceof ResponsesSheetError || error instanceof DomainError) return error.message.slice(0, MAX_ERROR);
  if (isNetworkError(error)) return "Google Sheets could not be reached.";
  console.error("[responses] sync: unexpected error reading the sheet", error);
  return "The responses sheet could not be read (unexpected error) — see the server log.";
}

function unmatchedOf(plan: ResponsesPlan, parsed: ParsedResponses): SheetSyncUnmatched[] {
  const matched = new Set(plan.entries.map((e) => e.rowKey));
  const out: SheetSyncUnmatched[] = [];
  for (const s of parsed.submissions) {
    const key = rowKeyOf(s);
    if (!matched.has(key)) out.push({ key, row: s.row, reason: "student", text: `student code “${s.studentCodeRaw || "—"}”` });
  }
  for (const e of plan.entries) {
    if (e.grader.kind === "user" && e.grader.byCodeOnly) {
      out.push({ key: e.rowKey, row: e.row, reason: "code_no_email", text: `matched ${e.grader.name} by grader code (no email)` });
      continue;
    }
    if (e.grader.kind !== "label") continue;
    const g = e.grader;
    out.push(
      g.codeMatch
        ? { key: e.rowKey, row: e.row, reason: "code_only", text: `${g.label} — grader code of ${g.codeMatch.name} (matched by code only — confirm)` }
        : { key: e.rowKey, row: e.row, reason: "grader", text: g.label },
    );
  }
  return out.sort((a, b) => a.row - b.row || a.key.localeCompare(b.key)).slice(0, MAX_UNMATCHED);
}

function recordFailure(db: Db, actor: Actor | null, taskId: number, error: string, trigger: string, now: Date): SyncResult {
  db.transaction((tx) => {
    tx.insert(sheetSyncs)
      .values({ taskId, lastRunAt: now, ok: false, error })
      .onConflictDoUpdate({ target: sheetSyncs.taskId, set: { lastRunAt: now, ok: false, error } })
      .run();
    audit(tx, { actorId: actor?.id ?? null, action: "history.sync_failed", target: `task:${taskId}`, meta: { trigger, error } }, now);
  });
  return { ok: false, error };
}

/** Sync one task now. The caller checks who may trigger it (admin for "Sync now"; the scheduler for nightly). */
export async function syncTaskFromSheet(
  db: Db,
  deps: SyncDeps,
  by: { actor: Actor | null; trigger: "manual" | "nightly"; allowMassRemoval?: boolean },
  taskId: number,
  now: Date = new Date(),
): Promise<SyncResult> {
  const task = db.select({ sheetId: tasks.responsesSheetId }).from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task?.sheetId) return { ok: false, error: "This task has no responses sheet linked." };
  if (!deps.readTabs) return recordFailure(db, by.actor, taskId, NO_SERVICE_ACCOUNT, by.trigger, now);
  let parsed;
  try {
    parsed = parseResponsesSheet(await deps.readTabs(task.sheetId));
  } catch (error) {
    return recordFailure(db, by.actor, taskId, failureText(error), by.trigger, now);
  }
  // a sheet that came back empty is far more likely a broken link than a course with no gradings: remove nothing
  if (parsed.submissions.length === 0) return recordFailure(db, by.actor, taskId, EMPTY_SHEET, by.trigger, now);
  const source = { kind: "sheet" as const, ref: task.sheetId };
  try {
    return db.transaction(
      (tx) => {
        assertTaskWritable(tx, taskId);
        const plan = computeResponsesPlan(tx, taskId, parsed, source);
        const stored = tx
          .select({ n: count() })
          .from(sheetGradings)
          .where(and(eq(sheetGradings.taskId, taskId), eq(sheetGradings.source, source.kind)))
          .get()?.n ?? 0;
        const refusal = by.allowMassRemoval ? null : massRemoval(plan, parsed, stored);
        if (refusal) throw new DomainError("mass_removal", refusal);
        const applied = writePlan(tx, plan, now);
        const counts = { ...plan.counts, ...applied };
        const unmatched = unmatchedOf(plan, parsed);
        tx.insert(sheetSyncs)
          .values({ taskId, lastRunAt: now, lastSuccessAt: now, ok: true, error: null, counts, unmatched })
          .onConflictDoUpdate({ target: sheetSyncs.taskId, set: { lastRunAt: now, lastSuccessAt: now, ok: true, error: null, counts, unmatched } })
          .run();
        audit(tx, { actorId: by.actor?.id ?? null, action: "history.sync_responses", target: `task:${taskId}`, meta: { trigger: by.trigger, ...counts } }, now);
        return { ok: true as const, plan, applied };
      },
      { behavior: "immediate" },
    );
  } catch (error) {
    if (error instanceof DomainError) return recordFailure(db, by.actor, taskId, error.message.slice(0, MAX_ERROR), by.trigger, now);
    // SQLITE_BUSY and friends: say so on the task (the next run retries) rather than an error page for Sync now
    if (error instanceof Error && error.name === "SqliteError") return recordFailure(db, by.actor, taskId, DB_BUSY, by.trigger, now);
    throw error;
  }
}

/**
 * The nightly pass: at night (Tallinn), every task of an active course with a linked sheet that was not synced yet
 * this Tallinn day — one at a time, continuing past failures.
 */
export async function syncDueTasks(db: Db, deps: SyncDeps, now: Date = new Date()): Promise<{ taskId: number; ok: boolean }[]> {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Tallinn", hour: "2-digit", hourCycle: "h23" }).format(now));
  if (hour < NIGHT_START || hour >= NIGHT_END) return [];
  const today = tallinnDay(now);
  const linked = db
    .select({ id: tasks.id, lastRunAt: sheetSyncs.lastRunAt })
    .from(tasks)
    .innerJoin(courses, eq(courses.id, tasks.courseId))
    .leftJoin(sheetSyncs, eq(sheetSyncs.taskId, tasks.id))
    .where(and(isNotNull(tasks.responsesSheetId), isNull(tasks.removedAt), eq(courses.status, "active")))
    .orderBy(asc(tasks.sortOrder), asc(tasks.id))
    .all();
  const out: { taskId: number; ok: boolean }[] = [];
  for (const t of linked) {
    if (t.lastRunAt && tallinnDay(t.lastRunAt) === today) continue;
    const r = await syncTaskFromSheet(db, deps, { actor: null, trigger: "nightly" }, t.id, now);
    out.push({ taskId: t.id, ok: r.ok });
  }
  return out;
}
