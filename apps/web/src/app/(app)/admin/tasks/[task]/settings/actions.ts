"use server";

import { revalidatePath } from "next/cache";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { eq } from "drizzle-orm";
import { tasks } from "@/lib/db/schema";
import { fetchForm } from "@/lib/google/form-parser";
import { readWeights, sheetsClientFromEnv } from "@/lib/google/sheets";
import { weightFor } from "@/lib/google/weights";
import { recomputeLatePenalties } from "@/lib/grades/adjustments";
import { updateTaskMapping, updateTaskSettings } from "@/lib/grades/settings";
import { clearSheetGradings } from "@/lib/history/responses/clear";
import { syncDepsFromEnv } from "@/lib/history/responses/read-tabs";
import { syncTaskFromSheet } from "@/lib/history/responses/sync";
import { setGradeBy } from "@/lib/notify/grade-by";
import { setTaskReferencePaths } from "@/lib/reference/store";

export type SettingsState = { ok?: string; error?: string };

export interface FormPreview {
  title: string;
  items: number;
  units: { key: string; options: string[]; required: boolean; weight: number | null }[];
  weightsNote: string;
  warnings: string[];
}
export type PreviewFormState = { preview?: FormPreview; error?: string };

function id(value: FormDataEntryValue | null): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new DomainError("invalid_id", "Invalid id");
  return n;
}

function num(value: FormDataEntryValue | null, fallback: number): number {
  const s = String(value ?? "").trim().replace(",", ".");
  if (s === "") return fallback;
  const n = Number(s);
  if (!Number.isFinite(n)) throw new DomainError("invalid_number", `“${s}” is not a number`);
  return n;
}

function refusal(error: unknown): { error: string } {
  if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
  throw error;
}

export async function saveMappingAction(_prev: SettingsState, formData: FormData): Promise<SettingsState> {
  const admin = await requireAdmin();
  try {
    const taskId = id(formData.get("taskId"));
    updateTaskMapping(getDb(), actorOf(admin), taskId, {
      formUrl: String(formData.get("formUrl") ?? ""),
      responsesSheetId: String(formData.get("responsesSheetId") ?? ""),
      specId: String(formData.get("specId") ?? ""),
    });
    revalidatePath(`/admin/tasks/${taskId}/settings`);
    return { ok: "Links saved." };
  } catch (error) {
    return refusal(error);
  }
}

export async function saveSettingsAction(_prev: SettingsState, formData: FormData): Promise<SettingsState> {
  const admin = await requireAdmin();
  try {
    const taskId = id(formData.get("taskId"));
    const cap = String(formData.get("penaltyCap") ?? "").trim();
    updateTaskSettings(getDb(), actorOf(admin), taskId, {
      similarity: { flag: num(formData.get("similarityFlag"), 0.5), strong: num(formData.get("similarityStrong"), 0.8) },
      appendToSheet: formData.get("appendToSheet") === "on",
      allowNegative: formData.get("allowNegative") === "on",
      latePenalty: {
        enabled: formData.get("penaltyEnabled") === "on",
        pointsPerDay: num(formData.get("penaltyPerDay"), 1),
        cap: cap === "" ? null : num(cap, 0),
        graceMinutes: num(formData.get("penaltyGrace"), 0),
      },
    });
    revalidatePath(`/admin/tasks/${taskId}/settings`);
    // A changed late-penalty rule applies to the grades already saved (visible system adjustments).
    try {
      const { changed } = recomputeLatePenalties(getDb(), actorOf(admin), taskId);
      return { ok: changed > 0 ? `Settings saved; late penalty updated on ${changed} grade${changed > 1 ? "s" : ""}.` : "Settings saved." };
    } catch (error) {
      return { error: `Settings saved, but the late penalties could not be updated: ${error instanceof Error ? error.message : "unknown error"}` };
    }
  } catch (error) {
    return refusal(error);
  }
}

/** "Grade by" date: YYYY-MM-DD from the date input, or empty for the default (the Tallinn day 7 days after the due date, end of day). */
export async function saveGradeByAction(_prev: SettingsState, formData: FormData): Promise<SettingsState> {
  const admin = await requireAdmin();
  try {
    const taskId = id(formData.get("taskId"));
    const day = String(formData.get("gradeBy") ?? "").trim();
    setGradeBy(getDb(), actorOf(admin), taskId, day === "" ? null : day);
    revalidatePath(`/admin/tasks/${taskId}/settings`);
    return { ok: day === "" ? "Grade-by date cleared: the default applies." : "Grade-by date saved." };
  } catch (error) {
    return refusal(error);
  }
}

/** "Parse form" preview: the form's answerable rows, with Numeric-tab weights when a sheet + service account exist. */
export async function previewFormAction(_prev: PreviewFormState, formData: FormData): Promise<PreviewFormState> {
  await requireAdmin();
  try {
    const task = getDb().select().from(tasks).where(eq(tasks.id, id(formData.get("taskId")))).get();
    if (!task?.formUrl) return { error: "Save the form link first." };
    const rubric = await fetchForm(task.formUrl);
    let weights: Map<string, number> | null = null;
    let weightsNote = "No responses sheet linked — points preview unavailable.";
    if (task.responsesSheetId) {
      try {
        weights = await readWeights(await sheetsClientFromEnv(), task.responsesSheetId);
        weightsNote = `Weights read from the Numeric tab (${weights.size} columns).`;
      } catch (error) {
        weightsNote = `Could not read the Numeric tab: ${error instanceof Error ? error.message : "unknown error"}.`;
      }
    }
    return {
      preview: {
        title: rubric.title,
        items: rubric.items.length,
        units: rubric.units.map((u) => ({ key: u.rowKey, options: u.options, required: u.required, weight: weights ? (weightFor(weights, u.rowKey) ?? null) : null })),
        weightsNote,
        warnings: rubric.warnings,
      },
    };
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    return { error: `Could not read the form: ${error instanceof Error ? error.message : "unknown error"}` };
  }
}

/** Task settings → Past grading → "Sync now": the same sync as the nightly run, by an admin. */
export async function syncNowAction(_prev: SettingsState, formData: FormData): Promise<SettingsState> {
  const admin = await requireAdmin();
  try {
    const taskId = id(formData.get("taskId"));
    const out = await syncTaskFromSheet(getDb(), syncDepsFromEnv(), { actor: actorOf(admin), trigger: "manual", allowMassRemoval: formData.get("allowRemoval") === "on" }, taskId);
    revalidatePath(`/admin/tasks/${taskId}/settings`);
    if (!out.ok) return { error: out.error };
    const a = out.applied;
    return { ok: `Synced: ${a.created} new, ${a.updated} updated, ${a.unchanged} unchanged, ${a.removed} removed.` };
  } catch (error) {
    return refusal(error);
  }
}

/** Task settings → Past grading → "Clear imported gradings": the admin typed the task's title. */
export async function clearPastGradingAction(_prev: SettingsState, formData: FormData): Promise<SettingsState> {
  const admin = await requireAdmin();
  try {
    const taskId = id(formData.get("taskId"));
    const { removed } = clearSheetGradings(getDb(), actorOf(admin), taskId, String(formData.get("confirm") ?? ""));
    revalidatePath(`/admin/tasks/${taskId}/settings`);
    return { ok: `Removed ${removed} imported gradings.` };
  } catch (error) {
    return refusal(error);
  }
}

/** S41 "Reference files for the AI": the admin's choice of files, or back to the automatic match. */
export async function saveReferenceFilesAction(_prev: SettingsState, formData: FormData): Promise<SettingsState> {
  const admin = await requireAdmin();
  try {
    const taskId = id(formData.get("taskId"));
    const automatic = formData.get("mode") === "auto";
    const paths = formData.getAll("path").map(String);
    setTaskReferencePaths(getDb(), actorOf(admin), taskId, automatic ? null : paths);
    revalidatePath(`/admin/tasks/${taskId}/settings`);
    return { ok: automatic ? "Back to the automatic match." : `Saved: ${paths.length} file${paths.length === 1 ? "" : "s"}.` };
  } catch (error) {
    return refusal(error);
  }
}
