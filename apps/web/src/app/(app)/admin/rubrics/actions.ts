"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { FormParseError } from "@/lib/google/form-parser";
import { readWeights, sheetsClientFromEnv } from "@/lib/google/sheets";
import { saveMedia } from "@/lib/media/store";
import { editFormId, formsAuthFromEnv } from "@/lib/rubrics/forms-api";
import { formFetcher } from "@/lib/rubrics/form-source";
import { fetchImages, importGoogleForm } from "@/lib/rubrics/import-google";
import { mediaOf, type Rubric } from "@/lib/rubrics/model";
import {
  assignToTask,
  attachMediaIds,
  createRubric,
  deleteDraft,
  duplicateRubric,
  editRubric,
  getVersion,
  publishVersion,
  saveDraft,
  saveImportedRubric,
} from "@/lib/rubrics/repo";
import { applyRescore, previewRescore, type RescorePreview, type RescorePreviewRow } from "@/lib/rubrics/rescore";
import { fixVersionText } from "@/lib/rubrics/text-fix";
import { RubricInvalidError, RubricLockedError } from "@/lib/rubrics/versioning";

function toId(value: unknown): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new DomainError("invalid_id", "Invalid id");
  return id;
}

function optionalId(value: FormDataEntryValue | null): number | null {
  return value === null || value === "" ? null : toId(value);
}

/** Business-rule refusals as a message; anything else is a bug and propagates. */
function refusal(error: unknown): string | null {
  if (error instanceof DomainError || error instanceof RubricLockedError || error instanceof RubricInvalidError) return error.message;
  if (error instanceof AccessDeniedError) return "Admins only.";
  if (error instanceof Error && error.name === "ZodError") return "The sheet has invalid content.";
  return null;
}

const refresh = (rubricId?: number) => {
  revalidatePath("/admin/rubrics");
  if (rubricId) revalidatePath(`/admin/rubrics/${rubricId}/edit`);
};

/** Run a creating mutation; refusals (archived course, removed task, …) come back to the list as ?error=. */
function createOrRefuse(run: () => { rubricId: number }): number {
  try {
    return run().rubricId;
  } catch (error) {
    const message = refusal(error);
    if (message) redirect(`/admin/rubrics?error=${encodeURIComponent(message)}`);
    throw error;
  }
}

export async function createRubricAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const rubricId = createOrRefuse(() =>
    createRubric(getDb(), actorOf(admin), { title: String(formData.get("title") ?? ""), taskId: optionalId(formData.get("taskId")) }),
  );
  refresh();
  redirect(`/admin/rubrics/${rubricId}/edit`);
}

export type SaveResult = { ok: true; savedAt: string } | { ok: false; error: string };

/** Autosave target for the builder. */
export async function saveDraftAction(versionId: number, content: Rubric): Promise<SaveResult> {
  const admin = await requireAdmin();
  try {
    const { updatedAt } = saveDraft(getDb(), actorOf(admin), toId(versionId), content);
    return { ok: true, savedAt: updatedAt.toISOString() };
  } catch (error) {
    const message = refusal(error);
    if (message) return { ok: false, error: message };
    throw error;
  }
}

export async function publishAction(versionId: number): Promise<string | null> {
  const admin = await requireAdmin();
  try {
    const r = publishVersion(getDb(), actorOf(admin), toId(versionId));
    refresh(Number(r.id));
    return null;
  } catch (error) {
    const message = refusal(error);
    if (message) return message;
    throw error;
  }
}

export async function newVersionAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const rubricId = toId(formData.get("rubricId"));
  const { versionId } = editRubric(getDb(), actorOf(admin), rubricId);
  refresh(rubricId);
  redirect(`/admin/rubrics/${rubricId}/edit?v=${versionId}`);
}

export async function assignAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const rubricId = toId(formData.get("rubricId"));
  const versionId = toId(formData.get("versionId"));
  let notice = "assigned";
  try {
    assignToTask(getDb(), actorOf(admin), versionId, toId(formData.get("taskId")));
  } catch (error) {
    const message = refusal(error);
    if (!message) throw error;
    notice = `error:${message}`;
  }
  refresh(rubricId);
  redirect(`/admin/rubrics/${rubricId}/edit?v=${versionId}&notice=${encodeURIComponent(notice)}`);
}

export async function duplicateAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const rubricId = createOrRefuse(() =>
    duplicateRubric(getDb(), actorOf(admin), toId(formData.get("versionId")), {
      taskId: optionalId(formData.get("taskId")),
      title: String(formData.get("title") ?? ""),
    }),
  );
  refresh();
  redirect(`/admin/rubrics/${rubricId}/edit`);
}

export async function deleteDraftAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const rubricId = toId(formData.get("rubricId"));
  const { rubricDeleted } = deleteDraft(getDb(), actorOf(admin), toId(formData.get("versionId")));
  refresh(rubricId);
  redirect(rubricDeleted ? "/admin/rubrics" : `/admin/rubrics/${rubricId}/edit`);
}

export interface ImportState {
  error?: string;
  result?: {
    rubricId: number;
    versionId: number;
    outcome: string;
    title: string;
    warnings: string[];
    missingImages: string[];
    weightsApplied: boolean;
    attached: number;
  };
}

async function imageDeps(actor: ReturnType<typeof actorOf>) {
  const db = getDb();
  return {
    formsAuth: await formsAuthFromEnv(),
    storeImage: (bytes: Uint8Array, name: string) => saveMedia(db, actor, { bytes, originalName: name }).row.id,
  };
}

/** Import a Google Form (structure + Numeric weights + images) as a new draft or a new draft version. */
export async function importGoogleAction(_prev: ImportState, formData: FormData): Promise<ImportState> {
  const admin = await requireAdmin();
  const actor = actorOf(admin);
  const formUrl = String(formData.get("formUrl") ?? "").trim();
  const responsesSheetId = String(formData.get("responsesSheetId") ?? "").trim() || undefined;
  const editLink = String(formData.get("editLink") ?? "").trim();
  if (!formUrl) return { error: "Paste the form's published link." };
  try {
    const editId = editLink ? editFormId(editLink) : undefined;
    const result = await importGoogleForm(
      { formUrl, responsesSheetId, editFormId: editId },
      {
        fetchForm: formFetcher(),
        readWeights: process.env.GOOGLE_SA_JSON ? async (sheetId) => readWeights(await sheetsClientFromEnv(), sheetId) : undefined,
        ...(await imageDeps(actor)),
      },
    );
    const saved = saveImportedRubric(getDb(), actor, result.rubric, {
      sourceRef: result.formId,
      taskId: optionalId(formData.get("taskId")),
      // The public form has no points: keep the ones set in the app unless the Numeric tab supplied them.
      keepPoints: !result.weightsApplied,
    });
    refresh(saved.rubricId);
    return {
      result: {
        ...saved,
        title: result.rubric.title,
        warnings: result.warnings,
        missingImages: result.missingImages.map((m) => m.itemTitle),
        weightsApplied: result.weightsApplied,
        attached: result.attached,
      },
    };
  } catch (error) {
    if (error instanceof FormParseError || (error instanceof Error && error.name === "FormsApiError")) return { error: error.message };
    const message = refusal(error);
    if (message) return { error: message };
    throw error;
  }
}

export interface RetryState {
  error?: string;
  done?: { attached: number; missing: number; warnings: string[] };
}

/** "Retry missing images" on an imported draft (never touches a published or frozen version). */
export async function retryImagesAction(_prev: RetryState, formData: FormData): Promise<RetryState> {
  const admin = await requireAdmin();
  const actor = actorOf(admin);
  const db = getDb();
  try {
    const versionId = toId(formData.get("versionId"));
    const current = getVersion(db, actor, versionId);
    if (current.status !== "draft") return { error: "Only drafts can change — use “Edit” to start a new version first." };
    const editLink = String(formData.get("editLink") ?? "");
    const out = await fetchImages(current, current.sourceRef ?? "", editLink ? editFormId(editLink) : undefined, await imageDeps(actor));
    // Merge only the fetched ids into the draft as it is now (the admin may have kept editing meanwhile).
    const found = Object.fromEntries(mediaOf(out.rubric).flatMap((m) => (m.mediaId ? [[m.id, { mediaId: m.mediaId, alt: m.alt }]] : [])));
    const { attached } = attachMediaIds(db, actor, versionId, found);
    refresh(Number(current.id));
    return { done: { attached, missing: out.missingImages.length, warnings: out.warnings } };
  } catch (error) {
    if (error instanceof Error && error.name === "FormsApiError") return { error: error.message };
    const message = refusal(error);
    if (message) return { error: message };
    throw error;
  }
}

export type RescoreRowView = Omit<RescorePreviewRow, "answers"> & { answers?: undefined };
export type RescorePreviewState = { error: string } | { preview: Omit<RescorePreview, "rows"> & { rows: RescoreRowView[] } };

/** "Re-score existing grades with version n" — preview only, nothing written. */
export async function previewRescoreAction(versionId: number, taskId: number): Promise<RescorePreviewState> {
  const admin = await requireAdmin();
  try {
    const preview = previewRescore(getDb(), actorOf(admin), { versionId: toId(versionId), taskId: toId(taskId) });
    // Answers stay on the server; the dialog only needs names and scores.
    return { preview: { ...preview, rows: preview.rows.map((row) => ({ ...row, answers: undefined })) } };
  } catch (error) {
    const message = refusal(error);
    if (message) return { error: message };
    throw error;
  }
}

export async function applyRescoreAction(versionId: number, taskId: number): Promise<{ error: string } | { applied: number; changed: number; skipped: number }> {
  const admin = await requireAdmin();
  try {
    const result = applyRescore(getDb(), actorOf(admin), { versionId: toId(versionId), taskId: toId(taskId) });
    revalidatePath("/admin/rubrics");
    return result;
  } catch (error) {
    const message = refusal(error);
    if (message) return { error: message };
    throw error;
  }
}

export type FixWordingResult = { error: string } | { ok: string };

/** "Fix wording" (S51): correct the text of a published or frozen version in place — no new version. */
export async function fixWordingAction(versionId: number, openedAt: string, content: Rubric): Promise<FixWordingResult> {
  const admin = await requireAdmin();
  const opened = new Date(String(openedAt));
  if (Number.isNaN(opened.getTime())) return { error: "Reload the page and try again." };
  try {
    const out = fixVersionText(getDb(), actorOf(admin), toId(versionId), content, opened);
    revalidatePath("/admin/rubrics", "layout");
    revalidatePath("/review", "layout");
    if (out.changes.length === 0) return { ok: "Nothing changed." };
    const relabelled = out.gradesUpdated + out.draftsUpdated;
    return { ok: `Saved ${out.changes.length} wording fix${out.changes.length === 1 ? "" : "es"}${relabelled > 0 ? ` · answers updated on ${out.gradesUpdated} grade record(s) and ${out.draftsUpdated} draft(s)` : ""}.` };
  } catch (error) {
    const message = refusal(error);
    if (message) return { error: message };
    throw error;
  }
}
