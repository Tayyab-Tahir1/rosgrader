import { createHash } from "node:crypto";
import { and, asc, count, desc, eq, inArray, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, grades, media, rubrics, rubricVersions, type RubricVersionRow, taskRubric, tasks, users } from "@/lib/db/schema";
import { mapMedia, mediaOf, type Rubric, type RubricSource, rubricSchema, withDerivedKeys } from "./model";
import { carryPoints, diffSheets, isUnchanged, type SheetDiff } from "./sheet-diff";
import { assertEditable, nextDraft, publish, RubricLockedError, statusAfterGrade } from "./versioning";

/**
 * Persistence for rubrics. Every mutation is admin-only (S1 `assertAdmin`) and audited. A version's JSON
 * snapshot is authoritative for its content; `version`, `status` and ids always come from the row.
 */

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export function contentHash(r: Rubric): string {
  // Version, status and id live in the row; only the content itself is hashed.
  return createHash("sha256").update(JSON.stringify({ ...r, version: undefined, status: undefined, id: undefined })).digest("hex");
}

function fromRow(row: RubricVersionRow, taskId: number | null): Rubric {
  const content = rubricSchema.parse(row.content);
  return { ...content, id: String(row.rubricId), version: row.version, status: row.status, ...(taskId ? { taskId } : { taskId: undefined }) };
}

function blank(title: string): Rubric {
  return {
    id: "new",
    title,
    description: "",
    version: 1,
    status: "draft",
    source: "native",
    sections: [{ id: "s-1", title: "Section 1", items: [] }],
  };
}

function assertMediaExist(db: Pick<Db, "select">, r: Rubric): void {
  const ids = [...new Set(mediaOf(r).flatMap((m) => (m.mediaId ? [m.mediaId] : [])))];
  if (ids.length === 0) return;
  const found = db.select({ id: media.id }).from(media).where(inArray(media.id, ids)).all();
  if (found.length !== ids.length) throw new DomainError("unknown_media", "The sheet references media that was never uploaded");
}

function versionRow(db: Pick<Db, "select">, versionId: number): RubricVersionRow {
  const row = db.select().from(rubricVersions).where(eq(rubricVersions.id, versionId)).get();
  if (!row) throw new DomainError("not_found", "Rubric version not found");
  return row;
}

function rubricTaskId(db: Pick<Db, "select">, rubricId: number): number | null {
  return db.select({ taskId: rubrics.taskId }).from(rubrics).where(eq(rubrics.id, rubricId)).get()?.taskId ?? null;
}

function isGraded(db: Pick<Db, "select">, versionId: number): boolean {
  return (db.select({ n: count() }).from(grades).where(eq(grades.rubricVersionId, versionId)).get()?.n ?? 0) > 0;
}

/**
 * A sheet may only be linked to a task that can still be graded: its course is not archived (S2's
 * `assertTaskWritable`) and the Moodle assignment was not removed.
 */
function assertTaskUsable(db: Pick<Db, "select">, taskId: number): void {
  assertTaskWritable(db, taskId);
  const task = db.select({ removedAt: tasks.removedAt, title: tasks.title }).from(tasks).where(eq(tasks.id, taskId)).get();
  if (task?.removedAt) throw new DomainError("task_removed", `“${task.title}” was removed from Moodle and can't take a grading sheet`);
}

function prepare(content: Rubric): Rubric {
  return withDerivedKeys(rubricSchema.parse(content));
}

export interface CreateRubricInput {
  title: string;
  taskId?: number | null;
  source?: RubricSource;
  sourceRef?: string | null;
  content?: Rubric;
}

export function createRubric(db: Db, actor: Actor, input: CreateRubricInput, now: Date = new Date()): { rubricId: number; versionId: number } {
  assertAdmin(db, actor);
  const title = input.title.trim() || "Untitled grading sheet";
  return db.transaction((tx) => {
    if (input.taskId) assertTaskUsable(tx, input.taskId);
    const rubric = tx
      .insert(rubrics)
      .values({ title, taskId: input.taskId ?? null, source: input.source ?? "native", sourceRef: input.sourceRef ?? null, createdBy: actor.id, createdAt: now, updatedAt: now })
      .returning()
      .get();
    const content = prepare({ ...(input.content ?? blank(title)), title, version: 1, status: "draft", source: input.source ?? "native", sourceRef: input.sourceRef ?? undefined });
    assertMediaExist(tx, content);
    const version = tx
      .insert(rubricVersions)
      .values({ rubricId: rubric.id, version: 1, status: "draft", content, contentHash: contentHash(content), createdBy: actor.id, createdAt: now, updatedAt: now })
      .returning()
      .get();
    audit(tx, { actorId: actor.id, action: "rubric.create", target: `rubric:${rubric.id}`, meta: { title, source: rubric.source, taskId: rubric.taskId } }, now);
    return { rubricId: rubric.id, versionId: version.id };
  });
}

export interface RubricListRow {
  id: number;
  title: string;
  source: RubricSource;
  taskId: number | null;
  taskTitle: string | null;
  courseName: string | null;
  latest: { id: number; version: number; status: RubricVersionRow["status"]; updatedAt: Date };
  published: { id: number; version: number } | null;
  assignedTo: { taskId: number; taskTitle: string; version: number }[];
  updatedAt: Date;
}

export function listRubrics(db: Db, actor: Actor): RubricListRow[] {
  assertAdmin(db, actor);
  const rows = db
    .select({ r: rubrics, taskTitle: tasks.title, courseName: courses.name })
    .from(rubrics)
    .leftJoin(tasks, eq(tasks.id, rubrics.taskId))
    .leftJoin(courses, eq(courses.id, tasks.courseId))
    .orderBy(asc(courses.name), asc(tasks.sortOrder), asc(rubrics.title))
    .all();
  const versions = db
    .select({ id: rubricVersions.id, rubricId: rubricVersions.rubricId, version: rubricVersions.version, status: rubricVersions.status, updatedAt: rubricVersions.updatedAt })
    .from(rubricVersions)
    .orderBy(desc(rubricVersions.version))
    .all();
  const assigned = db
    .select({ taskId: taskRubric.taskId, taskTitle: tasks.title, versionId: taskRubric.rubricVersionId })
    .from(taskRubric)
    .innerJoin(tasks, eq(tasks.id, taskRubric.taskId))
    .all();
  return rows.map(({ r, taskTitle, courseName }) => {
    const mine = versions.filter((v) => v.rubricId === r.id);
    const latest = mine[0];
    const published = mine.find((v) => v.status !== "draft") ?? null;
    return {
      id: r.id,
      title: r.title,
      source: r.source,
      taskId: r.taskId,
      taskTitle: taskTitle ?? null,
      courseName: courseName ?? null,
      latest: { id: latest.id, version: latest.version, status: latest.status, updatedAt: latest.updatedAt },
      published: published ? { id: published.id, version: published.version } : null,
      assignedTo: assigned.flatMap((a) => {
        const v = mine.find((m) => m.id === a.versionId);
        return v ? [{ taskId: a.taskId, taskTitle: a.taskTitle, version: v.version }] : [];
      }),
      updatedAt: latest.updatedAt,
    };
  });
}

export interface VersionMeta {
  id: number;
  version: number;
  status: RubricVersionRow["status"];
  createdAt: Date;
  updatedAt: Date;
  publishedAt: Date | null;
  frozenAt: Date | null;
  createdByName: string | null;
}

export interface RubricDetail {
  id: number;
  title: string;
  source: RubricSource;
  sourceRef: string | null;
  taskId: number | null;
  versions: VersionMeta[];
}

export function getRubricDetail(db: Db, actor: Actor, rubricId: number): RubricDetail {
  assertAdmin(db, actor);
  const r = db.select().from(rubrics).where(eq(rubrics.id, rubricId)).get();
  if (!r) throw new DomainError("not_found", "Rubric not found");
  const versions = db
    .select({
      id: rubricVersions.id,
      version: rubricVersions.version,
      status: rubricVersions.status,
      createdAt: rubricVersions.createdAt,
      updatedAt: rubricVersions.updatedAt,
      publishedAt: rubricVersions.publishedAt,
      frozenAt: rubricVersions.frozenAt,
      createdByName: users.fullName,
    })
    .from(rubricVersions)
    .leftJoin(users, eq(users.id, rubricVersions.createdBy))
    .where(eq(rubricVersions.rubricId, rubricId))
    .orderBy(desc(rubricVersions.version))
    .all();
  return { id: r.id, title: r.title, source: r.source, sourceRef: r.sourceRef, taskId: r.taskId, versions };
}

/** Any version's content, for the builder and admin preview. */
export function getVersion(db: Db, actor: Actor, versionId: number): Rubric {
  assertAdmin(db, actor);
  const row = versionRow(db, versionId);
  return fromRow(row, rubricTaskId(db, row.rubricId));
}

/** A published/frozen version for grading or viewing — any active user; drafts stay admin-only. */
export function getVersionForGrading(db: Db, actor: Actor, versionId: number): Rubric {
  const row = versionRow(db, versionId);
  if (row.status === "draft") {
    assertAdmin(db, actor);
  } else {
    const user = db.select({ active: users.active }).from(users).where(eq(users.id, actor.id)).get();
    if (!user?.active) throw new AccessDeniedError("Active account required");
  }
  return fromRow(row, rubricTaskId(db, row.rubricId));
}

/** The version a task is graded with, if one is assigned (S4 reads this for the review workspace). */
export function getTaskRubricVersionId(db: Pick<Db, "select">, taskId: number): number | null {
  return db.select({ id: taskRubric.rubricVersionId }).from(taskRubric).where(eq(taskRubric.taskId, taskId)).get()?.id ?? null;
}

const DRAFT_AUDIT_EVERY_MS = 10 * 60 * 1000;

/** Autosave target: replace a draft's content. Published, frozen or graded versions refuse. */
export function saveDraft(db: Db, actor: Actor, versionId: number, content: Rubric, now: Date = new Date()): { updatedAt: Date; content: Rubric } {
  assertAdmin(db, actor);
  return db.transaction((tx) => {
    const row = versionRow(tx, versionId);
    assertEditable(row.status);
    if (isGraded(tx, versionId)) throw new RubricLockedError("frozen");
    const prepared = prepare({ ...content, version: row.version, status: "draft" });
    assertMediaExist(tx, prepared);
    tx.update(rubricVersions).set({ content: prepared, contentHash: contentHash(prepared), updatedAt: now }).where(eq(rubricVersions.id, versionId)).run();
    tx.update(rubrics).set({ title: prepared.title.trim() || "Untitled grading sheet", updatedAt: now }).where(eq(rubrics.id, row.rubricId)).run();
    // Autosave runs every few seconds: audit a draft edit at most once per 10 minutes per version.
    const target = `rubric_version:${versionId}`;
    const last = tx
      .select({ at: auditLog.at })
      .from(auditLog)
      .where(and(eq(auditLog.action, "rubric.draft_saved"), eq(auditLog.target, target)))
      .orderBy(desc(auditLog.at))
      .limit(1)
      .get();
    if (!last || now.getTime() - last.at.getTime() >= DRAFT_AUDIT_EVERY_MS) {
      audit(tx, { actorId: actor.id, action: "rubric.draft_saved", target, meta: { rubricId: row.rubricId, version: row.version } }, now);
    }
    return { updatedAt: now, content: fromRow({ ...row, content: prepared }, rubricTaskId(tx, row.rubricId)) };
  });
}

export function publishVersion(db: Db, actor: Actor, versionId: number, now: Date = new Date()): Rubric {
  assertAdmin(db, actor);
  return db.transaction((tx) => {
    const row = versionRow(tx, versionId);
    const published = publish(fromRow(row, null));
    tx.update(rubricVersions).set({ status: "published", publishedAt: now, publishedBy: actor.id, updatedAt: now }).where(eq(rubricVersions.id, versionId)).run();
    audit(tx, { actorId: actor.id, action: "rubric.publish", target: `rubric_version:${versionId}`, meta: { rubricId: row.rubricId, version: row.version } }, now);
    return { ...published, taskId: rubricTaskId(tx, row.rubricId) ?? undefined };
  });
}

/** "Edit" a rubric: the open draft if there is one, else version n+1 as a draft copy of the latest. */
export function editRubric(db: Db, actor: Actor, rubricId: number, now: Date = new Date()): { versionId: number; created: boolean } {
  assertAdmin(db, actor);
  return db.transaction((tx) => {
    const latest = tx.select().from(rubricVersions).where(eq(rubricVersions.rubricId, rubricId)).orderBy(desc(rubricVersions.version)).limit(1).get();
    if (!latest) throw new DomainError("not_found", "Rubric not found");
    if (latest.status === "draft") return { versionId: latest.id, created: false };
    const draft = nextDraft(fromRow(latest, null));
    const row = tx
      .insert(rubricVersions)
      .values({ rubricId, version: draft.version, status: "draft", content: draft, contentHash: contentHash(draft), createdBy: actor.id, createdAt: now, updatedAt: now })
      .returning()
      .get();
    audit(tx, { actorId: actor.id, action: "rubric.new_version", target: `rubric_version:${row.id}`, meta: { rubricId, from: latest.version, version: draft.version } }, now);
    return { versionId: row.id, created: true };
  });
}

/** Delete an unpublished draft; deleting the only version removes the rubric. */
export function deleteDraft(db: Db, actor: Actor, versionId: number, now: Date = new Date()): { rubricDeleted: boolean } {
  assertAdmin(db, actor);
  return db.transaction((tx) => {
    const row = versionRow(tx, versionId);
    assertEditable(row.status);
    tx.delete(rubricVersions).where(eq(rubricVersions.id, versionId)).run();
    const left = tx.select({ n: count() }).from(rubricVersions).where(eq(rubricVersions.rubricId, row.rubricId)).get()?.n ?? 0;
    if (left === 0) tx.delete(rubrics).where(eq(rubrics.id, row.rubricId)).run();
    audit(tx, { actorId: actor.id, action: "rubric.delete_draft", target: `rubric_version:${versionId}`, meta: { rubricId: row.rubricId, version: row.version } }, now);
    return { rubricDeleted: left === 0 };
  });
}

/** Make a published version the one a task is graded with. */
export function assignToTask(db: Db, actor: Actor, versionId: number, taskId: number, now: Date = new Date()): void {
  assertAdmin(db, actor);
  db.transaction((tx) => {
    const row = versionRow(tx, versionId);
    if (row.status === "draft") throw new DomainError("not_published", "Publish the sheet before assigning it to a task");
    assertTaskUsable(tx, taskId);
    const previous = getTaskRubricVersionId(tx, taskId);
    tx.insert(taskRubric)
      .values({ taskId, rubricVersionId: versionId, assignedBy: actor.id, assignedAt: now })
      .onConflictDoUpdate({ target: taskRubric.taskId, set: { rubricVersionId: versionId, assignedBy: actor.id, assignedAt: now } })
      .run();
    tx.update(rubrics).set({ taskId, updatedAt: now }).where(and(eq(rubrics.id, row.rubricId))).run();
    // S51: the reviewer accepted older-version grades against the version in use then — another one asks them again
    const unaccepted =
      previous !== null && previous !== versionId
        ? tx.update(grades).set({ olderSheet: null }).where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true), eq(grades.olderSheet, "accepted"))).returning({ id: grades.id }).all().length
        : 0;
    audit(tx, { actorId: actor.id, action: "rubric.assign", target: `task:${taskId}`, meta: { versionId, rubricId: row.rubricId, version: row.version, previous, ...(unaccepted > 0 ? { unaccepted } : {}) } }, now);
  });
}

/** "Duplicate from…": a new native rubric whose v1 draft copies another version (any task/course). */
export function duplicateRubric(db: Db, actor: Actor, sourceVersionId: number, opts: { taskId?: number | null; title?: string } = {}, now: Date = new Date()) {
  assertAdmin(db, actor);
  const src = versionRow(db, sourceVersionId);
  const content = fromRow(src, null);
  const title = opts.title?.trim() || `${content.title} (copy)`;
  const created = createRubric(db, actor, { title, taskId: opts.taskId ?? null, source: "native", content: { ...structuredClone(content), sourceRef: undefined } }, now);
  audit(db, { actorId: actor.id, action: "rubric.duplicate", target: `rubric:${created.rubricId}`, meta: { from: sourceVersionId } }, now);
  return created;
}

/**
 * Called when a grade is saved with a version (S4): the version becomes frozen — immutable forever.
 * Refuses drafts. Idempotent.
 */
export function markVersionGraded(db: Pick<Db, "select" | "update">, versionId: number, now: Date = new Date()): void {
  const row = versionRow(db, versionId);
  const status = statusAfterGrade(row.status);
  if (row.status === status) return;
  db.update(rubricVersions).set({ status, frozenAt: now, updatedAt: now }).where(eq(rubricVersions.id, versionId)).run();
}

export type ImportOutcome = "created" | "new_version" | "updated_draft" | "unchanged" | "edited_draft" | "kept_draft" | "replaced_draft";

export interface ImportOptions {
  sourceRef: string;
  taskId?: number | null;
  /** Carry the current version's points over (the public form has none; off when Numeric weights were applied). */
  keepPoints?: boolean;
  /**
   * The open draft was edited in the app: "refuse" (default) throws, "ask" reports `edited_draft` and writes nothing,
   * "keep" leaves it (audited), "replace" overwrites it with the form (points carried when `keepPoints`).
   */
  onEditedDraft?: "refuse" | "ask" | "keep" | "replace";
}

export interface ImportSaved {
  rubricId: number;
  versionId: number;
  outcome: ImportOutcome;
  /** What the form changed against the latest version; null for a new sheet. */
  diff: SheetDiff | null;
}

/**
 * Store an imported Google Form rubric. Idempotent by content: the same form imported twice changes
 * nothing; a changed form updates the open draft or starts version n+1 — never touches a published or
 * frozen version.
 */
export function saveImportedRubric(db: Db, actor: Actor, content: Rubric, opts: ImportOptions, now: Date = new Date()): ImportSaved {
  assertAdmin(db, actor);
  // Re-import matches on the form id; without one, two different forms would collide.
  if (!opts.sourceRef.trim()) throw new DomainError("no_form_id", "The form's id could not be read — import refused");
  if (opts.taskId) assertTaskUsable(db, opts.taskId);
  const existing = db
    .select()
    .from(rubrics)
    .where(and(eq(rubrics.source, "google_form"), eq(rubrics.sourceRef, opts.sourceRef)))
    .orderBy(asc(rubrics.id))
    .limit(1)
    .get();
  if (!existing) {
    const created = createRubric(db, actor, { title: content.title, taskId: opts.taskId ?? null, source: "google_form", sourceRef: opts.sourceRef, content }, now);
    const row = versionRow(db, created.versionId);
    db.update(rubricVersions).set({ importedHash: row.contentHash }).where(eq(rubricVersions.id, created.versionId)).run();
    return { ...created, outcome: "created", diff: null };
  }
  return db.transaction((tx) => {
    const latest = tx.select().from(rubricVersions).where(eq(rubricVersions.rubricId, existing.id)).orderBy(desc(rubricVersions.version)).limit(1).get()!;
    const current = fromRow(latest, null);
    // Pictures already stored for the same form item carry over, so an import without Forms API access
    // (or with a failed download) never loses them.
    const known = new Map(mediaOf(current).flatMap((m) => (m.mediaId && m.sourceRef ? [[`${m.id}|${m.sourceRef}`, m]] : [])));
    const withKnown = mapMedia(content, (m) => {
      const prev = m.mediaId ? undefined : known.get(`${m.id}|${m.sourceRef}`);
      return prev ? { ...m, mediaId: prev.mediaId, alt: prev.alt } : m;
    });
    const withPoints = opts.keepPoints ? carryPoints(withKnown, current) : withKnown;
    const prepared = prepare({ ...withPoints, source: "google_form", sourceRef: opts.sourceRef, version: latest.version, status: "draft" });
    assertMediaExist(tx, prepared);
    const hash = contentHash(prepared);
    const base = { rubricId: existing.id, diff: diffSheets(current, prepared) };
    if (hash === latest.contentHash || hash === latest.importedHash || isUnchanged(current, prepared)) return { ...base, versionId: latest.id, outcome: "unchanged" as const };
    const target = { rubricId: existing.id };
    if (latest.status === "draft" && !isGraded(tx, latest.id)) {
      // Never overwrite an admin's work silently: only a draft untouched since its own import is replaced.
      const edited = latest.importedHash !== latest.contentHash;
      const choice = opts.onEditedDraft ?? "refuse";
      if (edited && choice === "refuse") {
        throw new DomainError("draft_edited", `Draft v${latest.version} was edited after it was imported — publish or delete it before importing the form again.`);
      }
      if (edited && choice === "ask") return { ...base, versionId: latest.id, outcome: "edited_draft" as const };
      if (edited && choice === "keep") {
        audit(tx, { actorId: actor.id, action: "rubric.import_kept", target: `rubric_version:${latest.id}`, meta: { ...target, sourceRef: opts.sourceRef } }, now);
        return { ...base, versionId: latest.id, outcome: "kept_draft" as const };
      }
      const outcome = edited ? ("replaced_draft" as const) : ("updated_draft" as const);
      tx.update(rubricVersions).set({ content: prepared, contentHash: hash, importedHash: hash, updatedAt: now }).where(eq(rubricVersions.id, latest.id)).run();
      audit(tx, { actorId: actor.id, action: "rubric.import", target: `rubric_version:${latest.id}`, meta: { ...target, outcome, sourceRef: opts.sourceRef } }, now);
      return { ...base, versionId: latest.id, outcome };
    }
    const version = latest.version + 1;
    const draft = { ...prepared, version };
    const row = tx
      .insert(rubricVersions)
      .values({ rubricId: existing.id, version, status: "draft", content: draft, contentHash: contentHash(draft), importedHash: contentHash(draft), createdBy: actor.id, createdAt: now, updatedAt: now })
      .returning()
      .get();
    tx.update(rubrics).set({ updatedAt: now }).where(eq(rubrics.id, existing.id)).run();
    audit(tx, { actorId: actor.id, action: "rubric.import", target: `rubric_version:${row.id}`, meta: { ...target, outcome: "new_version", version, sourceRef: opts.sourceRef } }, now);
    return { ...base, versionId: row.id, outcome: "new_version" as const };
  });
}

/**
 * Fill in media ids fetched for missing pictures ("retry"), merged into the draft as it is *now* — the
 * download may take a while and the admin may keep editing meanwhile. Only media still missing is set.
 */
export function attachMediaIds(
  db: Db,
  actor: Actor,
  versionId: number,
  found: Record<string, { mediaId: string; alt?: string }>,
  now: Date = new Date(),
): { attached: number } {
  assertAdmin(db, actor);
  return db.transaction((tx) => {
    const row = versionRow(tx, versionId);
    assertEditable(row.status);
    if (isGraded(tx, versionId)) throw new RubricLockedError("frozen");
    let attached = 0;
    const next = mapMedia(fromRow(row, null), (m) => {
      const hit = found[m.id];
      if (!hit || m.mediaId) return m;
      attached += 1;
      return { ...m, mediaId: hit.mediaId, alt: hit.alt?.trim() || m.alt };
    });
    if (attached === 0) return { attached };
    const prepared = prepare(next);
    assertMediaExist(tx, prepared);
    const hash = contentHash(prepared);
    const untouched = row.importedHash !== null && row.importedHash === row.contentHash;
    tx.update(rubricVersions)
      .set({ content: prepared, contentHash: hash, ...(untouched ? { importedHash: hash } : {}), updatedAt: now })
      .where(eq(rubricVersions.id, versionId))
      .run();
    audit(tx, { actorId: actor.id, action: "rubric.images_attached", target: `rubric_version:${versionId}`, meta: { rubricId: row.rubricId, attached } }, now);
    return { attached };
  });
}

export interface TaskBrief {
  id: number;
  slug: string;
  title: string;
  courseName: string | null;
}

/** Tasks that can take a sheet (active courses, assignments still in Moodle), for "assign" and "duplicate into". */
export function listTaskBriefs(db: Db, actor: Actor): TaskBrief[] {
  assertAdmin(db, actor);
  return db
    .select({ id: tasks.id, slug: tasks.slug, title: tasks.title, courseName: courses.name })
    .from(tasks)
    .innerJoin(courses, eq(courses.id, tasks.courseId))
    .where(and(isNull(tasks.removedAt), eq(courses.status, "active")))
    .orderBy(asc(courses.name), asc(tasks.sortOrder), asc(tasks.id))
    .all();
}

/** Every published/frozen version (for "Duplicate from…"). */
export function listPublishedVersions(db: Db, actor: Actor) {
  assertAdmin(db, actor);
  return db
    .select({
      id: rubricVersions.id,
      version: rubricVersions.version,
      status: rubricVersions.status,
      rubricId: rubrics.id,
      title: rubrics.title,
      taskTitle: tasks.title,
      courseName: courses.name,
    })
    .from(rubricVersions)
    .innerJoin(rubrics, eq(rubrics.id, rubricVersions.rubricId))
    .leftJoin(tasks, eq(tasks.id, rubrics.taskId))
    .leftJoin(courses, eq(courses.id, tasks.courseId))
    .where(inArray(rubricVersions.status, ["published", "frozen"]))
    .orderBy(asc(rubrics.title), desc(rubricVersions.version))
    .all();
}

/** Tasks currently graded with a version (for the builder's status line). */
export function tasksGradedWith(db: Db, actor: Actor, versionId: number): { id: number; title: string }[] {
  assertAdmin(db, actor);
  return db
    .select({ id: tasks.id, title: tasks.title })
    .from(taskRubric)
    .innerJoin(tasks, eq(tasks.id, taskRubric.taskId))
    .where(eq(taskRubric.rubricVersionId, versionId))
    .all();
}
