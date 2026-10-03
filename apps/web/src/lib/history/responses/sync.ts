import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courses, type SheetSyncUnmatched, sheetSyncs, tasks } from "@/lib/db/schema";
import { SheetsApiError } from "@/lib/google/sheets";
import { tallinnDay } from "@/lib/notify/grade-by";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { parseResponsesSheet, ResponsesSheetError } from "./parse";
import { computeResponsesPlan, type ResponsesApplyResult, type ResponsesPlan, writePlan } from "./plan";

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
const MAX_ERROR = 300;

/** A safe, short reason for the task page: never a raw error from the network stack. */
function failureText(error: unknown): string {
  if (error instanceof SheetsApiError) {
    if (error.status === 403) return "The sheet is not shared with the service account (HTTP 403).";
    if (error.status === 404) return "The responses sheet was not found (HTTP 404).";
    if (error.status === 500 && /GOOGLE_SA_JSON/.test(error.message)) return NO_SERVICE_ACCOUNT;
    return `Google Sheets refused the request (HTTP ${error.status}).`;
  }
  if (error instanceof ResponsesSheetError) return error.message.slice(0, MAX_ERROR);
  return "Google Sheets could not be reached.";
}

function unmatchedOf(plan: ResponsesPlan, parsedRows: { row: number; studentCodeRaw: string }[], matchedRows: Set<number>): SheetSyncUnmatched[] {
  const out: SheetSyncUnmatched[] = [];
  for (const r of parsedRows) if (!matchedRows.has(r.row)) out.push({ row: r.row, reason: "student", text: `student code “${r.studentCodeRaw || "—"}”` });
  for (const e of plan.entries) if (e.grader.kind === "label") out.push({ row: e.row, reason: "grader", text: e.grader.label });
  return out.sort((a, b) => a.row - b.row).slice(0, MAX_UNMATCHED);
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
  by: { actor: Actor | null; trigger: "manual" | "nightly" },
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
  const source = { kind: "sheet" as const, ref: task.sheetId };
  try {
    return db.transaction(
      (tx) => {
        assertTaskWritable(tx, taskId);
        const plan = computeResponsesPlan(tx, taskId, parsed, source);
        const applied = writePlan(tx, plan, now);
        const counts = { ...plan.counts, ...applied };
        const unmatched = unmatchedOf(plan, parsed.submissions, new Set(plan.entries.map((e) => e.row)));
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
