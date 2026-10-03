import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, rubrics, rubricVersions, taskRubric, tasks } from "@/lib/db/schema";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { updateTaskMapping } from "@/lib/grades/settings";
import { type Rubric, rubricSchema } from "./model";
import { assignToTask, getTaskRubricVersionId, type ImportOutcome, publishVersion, saveImportedRubric } from "./repo";
import { scoreRubric } from "./scoring";
import { diffSheets, type SheetDiff } from "./sheet-diff";

/**
 * "Load sheet" and "Update from link" (S17): a task's grading sheet straight from its Google Form link. The form is
 * fetched first (outside any transaction); everything written to the database then happens in one transaction, so a
 * refused step (archived course, a sheet failing the publish checks, …) leaves nothing behind. Failures are audited
 * separately (`rubric.load_failed`) — that is what the Tasks list shows as "Link broken".
 */

export interface LoadedForm {
  rubric: Rubric;
  formId: string;
  /** Points came from the Numeric tab (service account): they win over the points set in the app. */
  weightsApplied: boolean;
  warnings: string[];
}

export interface OtherTask {
  taskId: number;
  title: string;
  version: number;
}

/** "loaded" (now in use), or — for a task whose sheet already comes from this form — what Update from link returns. */
export type LoadSheetResult = { kind: "loaded"; versionId: number; version: number; outcome: ImportOutcome; pointsMissing: boolean } | UpdateResult;

export type UpdateResult =
  | { kind: "unchanged" }
  | { kind: "kept" }
  | { kind: "edited_draft"; versionId: number; diff: SheetDiff | null }
  | { kind: "new_version"; versionId: number; version: number; diff: SheetDiff | null; pointsMissing: boolean; alsoUsedBy: OtherTask[] };

const LOAD_ACTIONS = ["rubric.load_sheet", "rubric.update_from_link", "rubric.load_failed"] as const;
const REASON_MAX = 300;

/** Run `fn` in one transaction; the repo's own transactions nest inside it as savepoints. */
function inOneTransaction<T>(db: Db, fn: (tx: Db) => T): T {
  return db.transaction((tx) => fn(tx as unknown as Db));
}

function versionInfo(db: Db, versionId: number) {
  const row = db.select().from(rubricVersions).where(eq(rubricVersions.id, versionId)).get();
  if (!row) throw new DomainError("not_found", "Rubric version not found");
  return row;
}

function parsed(content: unknown): Rubric | null {
  const out = rubricSchema.safeParse(content);
  return out.success ? out.data : null;
}

/** Nothing to grade with yet: the sheet's maximum score is 0 (a sheet that no longer parses counts as missing). */
function pointsMissingIn(content: unknown): boolean {
  const rubric = parsed(content);
  return !rubric || scoreRubric(rubric, {}).max <= 0;
}

/** A version that could be put in use: published, or a draft untouched since its import. */
function isPending(db: Db, versionId: number): boolean {
  const row = versionInfo(db, versionId);
  return row.status !== "draft" || row.importedHash === row.contentHash;
}

/** Publish (if still a draft) and make `versionId` the one this task is graded with. Only this task moves. */
export function putVersionInUse(db: Db, actor: Actor, input: { taskId: number; versionId: number }, now: Date = new Date()): void {
  assertAdmin(db, actor);
  inOneTransaction(db, (tx) => {
    if (versionInfo(tx, input.versionId).status === "draft") publishVersion(tx, actor, input.versionId, now);
    assignToTask(tx, actor, input.versionId, input.taskId, now);
  });
}

/** The version to put in use after a load: the import's, except an admin's unfinished draft when a published one exists. */
function versionToUse(db: Db, versionId: number): number {
  const row = versionInfo(db, versionId);
  if (row.status !== "draft" || row.importedHash === row.contentHash) return versionId;
  const published = db
    .select({ id: rubricVersions.id })
    .from(rubricVersions)
    .where(and(eq(rubricVersions.rubricId, row.rubricId), ne(rubricVersions.status, "draft")))
    .orderBy(desc(rubricVersions.version))
    .limit(1)
    .get();
  return published?.id ?? versionId;
}

function sourceRefOf(db: Db, versionId: number): string | null {
  return (
    db.select({ sourceRef: rubrics.sourceRef }).from(rubricVersions).innerJoin(rubrics, eq(rubrics.id, rubricVersions.rubricId)).where(eq(rubricVersions.id, versionId)).get()
      ?.sourceRef ?? null
  );
}

/**
 * Paste the link once. A task without a sheet from this form gets it in one step: save the link, import, publish
 * and assign, in one transaction. A task whose sheet already comes from this form is never switched silently: the
 * load behaves like Update from link (a changed form is offered as a new version).
 */
export function loadSheetForTask(
  db: Db,
  actor: Actor,
  input: { taskId: number; formUrl: string; form: LoadedForm; onEditedDraft?: "keep" | "replace" },
  now: Date = new Date(),
): LoadSheetResult {
  assertAdmin(db, actor);
  return inOneTransaction(db, (tx) => {
    const task = tx.select().from(tasks).where(eq(tasks.id, input.taskId)).get();
    if (!task) throw new DomainError("not_found", "Task not found");
    updateTaskMapping(tx, actor, input.taskId, { formUrl: input.formUrl, responsesSheetId: task.responsesSheetId ?? "", specId: task.specId ?? "" }, now);
    const inUse = getTaskRubricVersionId(tx, input.taskId);
    if (inUse !== null && sourceRefOf(tx, inUse) === input.form.formId) return updateInTx(tx, actor, input, inUse, now);
    const saved = saveImportedRubric(
      tx,
      actor,
      input.form.rubric,
      { sourceRef: input.form.formId, taskId: input.taskId, keepPoints: !input.form.weightsApplied, onEditedDraft: input.onEditedDraft ?? "ask" },
      now,
    );
    if (saved.outcome === "edited_draft" || saved.outcome === "kept_draft") {
      // "Keep my edits" never changes what graders use; with no sheet in use there is nothing to keep using.
      if (saved.outcome === "kept_draft" && inUse === null) throw new DomainError("draft_kept", "Publish your draft first — then use it for this task.");
      audit(tx, { actorId: actor.id, action: "rubric.load_sheet", target: `task:${input.taskId}`, meta: { versionId: saved.versionId, outcome: saved.outcome } }, now);
      return saved.outcome === "kept_draft" ? { kind: "kept" as const } : { kind: "edited_draft" as const, versionId: saved.versionId, diff: saved.diff };
    }
    const versionId = versionToUse(tx, saved.versionId);
    putVersionInUse(tx, actor, { taskId: input.taskId, versionId }, now);
    const row = versionInfo(tx, versionId);
    audit(tx, { actorId: actor.id, action: "rubric.load_sheet", target: `task:${input.taskId}`, meta: { versionId, version: row.version, outcome: saved.outcome } }, now);
    return { kind: "loaded" as const, versionId, version: row.version, outcome: saved.outcome, pointsMissing: pointsMissingIn(row.content) };
  });
}

/** Other tasks graded with any version of the same sheet (they never move with this one). */
function alsoUsedBy(db: Db, rubricId: number, exceptTaskId: number): OtherTask[] {
  return db
    .select({ taskId: taskRubric.taskId, title: tasks.title, version: rubricVersions.version })
    .from(taskRubric)
    .innerJoin(rubricVersions, eq(rubricVersions.id, taskRubric.rubricVersionId))
    .innerJoin(tasks, eq(tasks.id, taskRubric.taskId))
    .where(and(eq(rubricVersions.rubricId, rubricId), ne(taskRubric.taskId, exceptTaskId)))
    .all();
}

/** Re-import into the sheet in use (`inUse`, same form): never changes what graders use. */
function updateInTx(tx: Db, actor: Actor, input: { taskId: number; form: LoadedForm; onEditedDraft?: "keep" | "replace" }, inUse: number, now: Date): UpdateResult {
  const saved = saveImportedRubric(
    tx,
    actor,
    input.form.rubric,
    { sourceRef: input.form.formId, keepPoints: !input.form.weightsApplied, onEditedDraft: input.onEditedDraft ?? "ask" },
    now,
  );
  // Every successful read is audited: it is what clears "Link broken" on the Tasks list.
  audit(tx, { actorId: actor.id, action: "rubric.update_from_link", target: `task:${input.taskId}`, meta: { versionId: saved.versionId, outcome: saved.outcome } }, now);
  switch (saved.outcome) {
    case "unchanged":
      // The form matches a newer version that was never put in use: offer it again (not an admin's unfinished draft).
      if (saved.versionId === inUse || !isPending(tx, saved.versionId)) return { kind: "unchanged" };
      break;
    case "kept_draft":
      return { kind: "kept" };
    case "edited_draft":
      return { kind: "edited_draft", versionId: saved.versionId, diff: saved.diff };
  }
  const row = versionInfo(tx, saved.versionId);
  return {
    kind: "new_version",
    versionId: row.id,
    version: row.version,
    diff: diffSheets(parsed(versionInfo(tx, inUse).content) ?? rubricSchema.parse(row.content), rubricSchema.parse(row.content)),
    pointsMissing: pointsMissingIn(row.content),
    alsoUsedBy: alsoUsedBy(tx, row.rubricId, input.taskId),
  };
}

/**
 * Re-read the task's form: "Nothing changed", or a new draft version (points carried over) that the admin then
 * puts in use with "Use the new version". An edited draft is never overwritten without the admin's choice.
 */
export function updateFromLink(
  db: Db,
  actor: Actor,
  input: { taskId: number; form: LoadedForm; onEditedDraft?: "keep" | "replace" },
  now: Date = new Date(),
): UpdateResult {
  assertAdmin(db, actor);
  return inOneTransaction(db, (tx) => {
    assertTaskWritable(tx, input.taskId);
    const inUse = getTaskRubricVersionId(tx, input.taskId);
    if (inUse === null) throw new DomainError("no_sheet", "This task has no grading sheet yet — Load the sheet first.");
    if (sourceRefOf(tx, inUse) !== input.form.formId) {
      throw new DomainError("different_form", "The saved link is a different form than the sheet in use — use Load sheet to switch to it.");
    }
    return updateInTx(tx, actor, input, inUse, now);
  });
}

/** Audit a failed load (called after the load's transaction rolled back). */
export function recordLoadFailure(db: Db, actor: Actor, taskId: number, reason: string, now: Date = new Date()): void {
  audit(db, { actorId: actor.id, action: "rubric.load_failed", target: `task:${taskId}`, meta: { reason: reason.slice(0, REASON_MAX) } }, now);
}

export type SheetStatus =
  | { kind: "sheet"; version: number }
  | { kind: "points_missing"; version: number }
  | { kind: "not_loaded" }
  | { kind: "link_broken"; reason: string; version?: number };

export interface SheetStatusInput {
  hasLink: boolean;
  assigned: { version: number; max: number } | null;
  lastAttempt: { ok: boolean; reason?: string } | null;
}

/** The sheet status a task row shows. A failure only counts while the link is still set and nothing loaded since. */
export function sheetStatusOf({ hasLink, assigned, lastAttempt }: SheetStatusInput): SheetStatus {
  if (hasLink && lastAttempt && !lastAttempt.ok) return { kind: "link_broken", reason: lastAttempt.reason ?? "unknown error", ...(assigned ? { version: assigned.version } : {}) };
  if (!assigned) return { kind: "not_loaded" };
  return assigned.max > 0 ? { kind: "sheet", version: assigned.version } : { kind: "points_missing", version: assigned.version };
}

/** The newest sheet-load attempt per task target; served by audit_log_target_action_idx (see the test). */
export function lastLoadAttemptsQuery(db: Db, targets: string[]) {
  return db
    .select({ target: auditLog.target, action: auditLog.action, meta: auditLog.meta, newest: sql<number>`max(${auditLog.id})` })
    .from(auditLog)
    .where(and(inArray(auditLog.action, [...LOAD_ACTIONS]), inArray(auditLog.target, targets)))
    .groupBy(auditLog.target);
}

/** Status for several tasks: one query for the assigned versions, one for the latest load attempt per task. */
export function taskSheetStatuses(db: Db, taskIds: number[]): Map<number, SheetStatus> {
  const out = new Map<number, SheetStatus>();
  if (taskIds.length === 0) return out;
  const links = new Map(db.select({ id: tasks.id, formUrl: tasks.formUrl }).from(tasks).where(inArray(tasks.id, taskIds)).all().map((t) => [t.id, !!t.formUrl]));
  const assigned = new Map(
    db
      .select({ taskId: taskRubric.taskId, version: rubricVersions.version, content: rubricVersions.content })
      .from(taskRubric)
      .innerJoin(rubricVersions, eq(rubricVersions.id, taskRubric.rubricVersionId))
      .where(inArray(taskRubric.taskId, taskIds))
      .all()
      .map((a) => [a.taskId, { version: a.version, max: pointsMissingIn(a.content) ? 0 : 1 }]),
  );
  // SQLite returns the other columns of the row holding MAX(id) — the newest load attempt of each task.
  const attempts = lastLoadAttemptsQuery(db, taskIds.map((id) => `task:${id}`)).all();
  const last = new Map(attempts.map((a) => [a.target, { ok: a.action !== "rubric.load_failed", reason: typeof a.meta?.reason === "string" ? a.meta.reason : undefined }]));
  for (const id of taskIds) {
    out.set(id, sheetStatusOf({ hasLink: links.get(id) ?? false, assigned: assigned.get(id) ?? null, lastAttempt: last.get(`task:${id}`) ?? null }));
  }
  return out;
}

/**
 * The task the sheet editor offers "Use for <task> now" and Update from link for: the requested one (?task=) only if
 * it is linked to this sheet (its own task, or graded with one of its versions); otherwise the sheet's own task.
 */
export function editorTaskFor(db: Db, rubricId: number, requested: string | undefined): { id: number; title: string; hasLink: boolean } | null {
  const own = db.select({ taskId: rubrics.taskId }).from(rubrics).where(eq(rubrics.id, rubricId)).get()?.taskId ?? null;
  const graded = db
    .select({ taskId: taskRubric.taskId })
    .from(taskRubric)
    .innerJoin(rubricVersions, eq(rubricVersions.id, taskRubric.rubricVersionId))
    .where(eq(rubricVersions.rubricId, rubricId))
    .all()
    .map((r) => r.taskId);
  const asked = Number(requested);
  const linked = new Set([...(own ? [own] : []), ...graded]);
  const id = Number.isSafeInteger(asked) && linked.has(asked) ? asked : own;
  if (!id) return null;
  const task = db.select({ id: tasks.id, title: tasks.title, formUrl: tasks.formUrl }).from(tasks).where(eq(tasks.id, id)).get();
  return task ? { id: task.id, title: task.title, hasLink: !!task.formUrl } : null;
}
