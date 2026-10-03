"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { rubricVersions, tasks } from "@/lib/db/schema";
import { FormParseError } from "@/lib/google/form-parser";
import { readWeights, sheetsClientFromEnv } from "@/lib/google/sheets";
import { saveMedia } from "@/lib/media/store";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { formsAuthFromEnv } from "@/lib/rubrics/forms-api";
import { formFetcher } from "@/lib/rubrics/form-source";
import { importGoogleForm } from "@/lib/rubrics/import-google";
import type { SheetDiff } from "@/lib/rubrics/sheet-diff";
import { type LoadedForm, loadSheetForTask, type OtherTask, putVersionInUse, recordLoadFailure, updateFromLink, type UpdateResult } from "@/lib/rubrics/task-sheet";
import { RubricInvalidError, RubricLockedError } from "@/lib/rubrics/versioning";

/** What the sheet panel shows after Load sheet / Update from link (plain data for the client). */
export type SheetActionState = {
  error?: string;
  ok?: string;
  /** "Loaded — set the points": link to the editor of the version in use. */
  editHref?: string;
  pointsMissing?: boolean;
  diff?: SheetDiff | null;
  /** A choice is needed: the open draft was edited in the app. */
  editedDraft?: boolean;
  /** Update from link made a new version, not yet in use. */
  newVersion?: { versionId: number; version: number; editHref: string; alsoUsedBy: OtherTask[] };
};

function toId(value: unknown): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new DomainError("invalid_id", "Invalid id");
  return n;
}

const choiceOf = (value: FormDataEntryValue | null) => (value === "keep" || value === "replace" ? value : undefined);

/** The sheet editor for a version, opened for this task (its "Use for <task> now" and Update from link). */
function editHrefOf(versionId: number, taskId: number): string {
  const row = getDb().select({ rubricId: rubricVersions.rubricId }).from(rubricVersions).where(eq(rubricVersions.id, versionId)).get();
  return row ? `/admin/rubrics/${row.rubricId}/edit?v=${versionId}&task=${taskId}` : "/admin/rubrics";
}

/** Fetch and convert the public form (Numeric weights when a service account is configured). Outside any transaction. */
async function readForm(actor: Actor, formUrl: string, responsesSheetId: string | null): Promise<LoadedForm> {
  const db = getDb();
  const result = await importGoogleForm(
    { formUrl, responsesSheetId: responsesSheetId ?? undefined },
    {
      fetchForm: formFetcher(),
      readWeights: process.env.GOOGLE_SA_JSON ? async (sheetId) => readWeights(await sheetsClientFromEnv(), sheetId) : undefined,
      formsAuth: await formsAuthFromEnv(),
      storeImage: (bytes, name) => saveMedia(db, actor, { bytes, originalName: name }).row.id,
    },
  );
  return { rubric: result.rubric, formId: result.formId, weightsApplied: result.weightsApplied, warnings: result.warnings };
}

/**
 * A failed load: the form could not be read or the sheet fails the publish checks — audited (after the rolled-back
 * transaction) so the Tasks list shows "Link broken". Refusals (archived course, …) are only reported.
 */
function failure(actor: Actor, taskId: number, error: unknown): SheetActionState {
  if (error instanceof FormParseError || error instanceof RubricInvalidError || (error instanceof Error && error.name === "FormsApiError")) {
    recordLoadFailure(getDb(), actor, taskId, error.message);
    revalidatePath("/admin/tasks");
    return { error: error.message };
  }
  if (error instanceof DomainError || error instanceof RubricLockedError) return { error: error.message };
  if (error instanceof AccessDeniedError) return { error: "Admins only." };
  throw error;
}

function refresh(taskId: number) {
  revalidatePath("/admin/tasks");
  revalidatePath(`/admin/tasks/${taskId}/settings`);
  revalidatePath("/admin/rubrics", "layout");
}

async function load(actor: Actor, taskId: number, formUrl: string, choice?: "keep" | "replace"): Promise<SheetActionState> {
  if (!formUrl) return { error: "Paste the Google Form link first." };
  const db = getDb();
  const task = db.select({ responsesSheetId: tasks.responsesSheetId }).from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task) return { error: "Task not found." };
  try {
    // Refuse archived courses before fetching (and storing any picture) for nothing.
    assertTaskWritable(db, taskId);
    const form = await readForm(actor, formUrl, task.responsesSheetId);
    const out = loadSheetForTask(db, actor, { taskId, formUrl, form, onEditedDraft: choice });
    refresh(taskId);
    if (out.kind !== "loaded") return updateView(out, taskId);
    return {
      ok: out.pointsMissing ? `Loaded v${out.version} — set the points.` : `Loaded v${out.version}; graders see it now.`,
      pointsMissing: out.pointsMissing,
      editHref: editHrefOf(out.versionId, taskId),
    };
  } catch (error) {
    return failure(actor, taskId, error);
  }
}

/** What the panel shows for an update (also a Load on a task whose sheet already comes from the same form). */
function updateView(out: UpdateResult, taskId: number): SheetActionState {
  switch (out.kind) {
    case "unchanged":
      return { ok: "Nothing changed." };
    case "kept":
      return { ok: "Kept your edits — the form was not applied, and graders keep the version in use." };
    case "edited_draft":
      return { editedDraft: true, diff: out.diff, editHref: editHrefOf(out.versionId, taskId) };
    case "new_version":
      return {
        diff: out.diff,
        pointsMissing: out.pointsMissing,
        newVersion: { versionId: out.versionId, version: out.version, editHref: editHrefOf(out.versionId, taskId), alsoUsedBy: out.alsoUsedBy },
      };
  }
}

/** Task Settings → Links: "Load sheet" with the pasted link (also saves it). */
export async function loadSheetAction(_prev: SheetActionState, formData: FormData): Promise<SheetActionState> {
  const admin = await requireAdmin();
  return load(actorOf(admin), toId(formData.get("taskId")), String(formData.get("formUrl") ?? "").trim(), choiceOf(formData.get("choice")));
}

/** Tasks list (row action and "Load all"): load with the task's saved link. */
export async function loadSavedSheetAction(taskId: number): Promise<{ ok: boolean; message: string }> {
  const admin = await requireAdmin();
  const id = toId(taskId);
  const task = getDb().select({ formUrl: tasks.formUrl }).from(tasks).where(eq(tasks.id, id)).get();
  const out = await load(actorOf(admin), id, task?.formUrl ?? "");
  if (out.editedDraft) return { ok: false, message: "The sheet's draft was edited in the app — open the task to choose." };
  if (out.newVersion) return { ok: false, message: `The form changed — open the task to use version ${out.newVersion.version}.` };
  return { ok: !out.error, message: out.error ?? out.ok ?? "" };
}

/** "Update from link": re-read the saved link; a change makes a new version that is not used until the admin says so. */
export async function updateFromLinkAction(_prev: SheetActionState, formData: FormData): Promise<SheetActionState> {
  const admin = await requireAdmin();
  const actor = actorOf(admin);
  const taskId = toId(formData.get("taskId"));
  const task = getDb().select({ formUrl: tasks.formUrl, responsesSheetId: tasks.responsesSheetId }).from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task?.formUrl) return { error: "Save the Google Form link first." };
  try {
    assertTaskWritable(getDb(), taskId);
    const form = await readForm(actor, task.formUrl, task.responsesSheetId);
    const out = updateFromLink(getDb(), actor, { taskId, form, onEditedDraft: choiceOf(formData.get("choice")) });
    refresh(taskId);
    return updateView(out, taskId);
  } catch (error) {
    return failure(actor, taskId, error);
  }
}

/** "Use the new version" / "Use for <task> now" / "Move <other task> too": publish if needed and assign — this task only. */
export async function putInUseAction(taskId: number, versionId: number): Promise<{ error?: string; ok?: string }> {
  const admin = await requireAdmin();
  try {
    putVersionInUse(getDb(), actorOf(admin), { taskId: toId(taskId), versionId: toId(versionId) });
    refresh(taskId);
    return { ok: "In use — graders see this version now." };
  } catch (error) {
    if (error instanceof DomainError || error instanceof RubricLockedError || error instanceof RubricInvalidError) return { error: error.message };
    if (error instanceof AccessDeniedError) return { error: "Admins only." };
    throw error;
  }
}
