"use server";

import { revalidatePath } from "next/cache";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { addGraderLink, type LinkTarget, removeGraderLink } from "@/lib/history/responses/links";
import { confirmLinkSuggestion, dismissLinkSuggestion } from "@/lib/history/responses/suggestions";
import { markAccessOk } from "@/lib/moodle/access/connections";
import { serviceAccess } from "@/lib/moodle/access/service";
import { moodleClientFromEnv } from "@/lib/moodle/client";
import { MoodleAuthError } from "@/lib/moodle/errors";
import { importMoodleGradeHistory } from "@/lib/moodle/grade-history";
import { expireAccess, moodleErrorMessage } from "../../_lib/sync";
import { currentCourse } from "../../_lib/context";

export type HistoryImportState = { ok?: string; error?: string };

/** "Import Moodle grades as history": read-only `mod_assign_get_grades` through the course's service access. */
export async function importMoodleHistoryAction(_prev: HistoryImportState, formData: FormData): Promise<HistoryImportState> {
  const admin = await requireAdmin();
  const course = await currentCourse();
  if (!course) return { error: "Add a course first" };
  if (Number(formData.get("courseId")) !== course.id) return { error: "The current course changed in another tab — reload this page first" };
  const db = getDb();
  const access = serviceAccess(db, course.id);
  if (!access) return { error: "No admin has connected Moodle access yet. Connect yours in Admin → Moodle connection." };
  try {
    const r = await importMoodleGradeHistory({ db, moodle: moodleClientFromEnv() }, actorOf(admin), course.id, access.token);
    markAccessOk(db, access.userId);
    revalidatePath("/admin/overview");
    return { ok: `Moodle history: ${r.created} new, ${r.updated} changed, ${r.unchanged} unchanged, ${r.removed} removed, ${r.skipped} skipped (no grade, not in this course, or the app's own published grade).` };
  } catch (error) {
    if (error instanceof MoodleAuthError) expireAccess(access);
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    return { error: moodleErrorMessage(error) };
  }
}

export type LinkState = { ok?: string; error?: string };

/** "user:12" or "pending:3" from the "This is…" picker. */
function linkTargetOf(value: FormDataEntryValue | null): LinkTarget | null {
  const m = /^(user|pending):(\d{1,9})$/.exec(String(value ?? ""));
  if (!m) return null;
  return m[1] === "user" ? { kind: "user", userId: Number(m[2]) } : { kind: "pending", pendingGraderId: Number(m[2]) };
}

/** Responses-sheet dry run → "This is…": link a sheet email to an app user or an Excel name (S26b, audited). */
export async function linkGraderEmailAction(_prev: LinkState, formData: FormData): Promise<LinkState> {
  const admin = await requireAdmin();
  const target = linkTargetOf(formData.get("target"));
  if (!target) return { error: "Choose who this is." };
  try {
    addGraderLink(getDb(), actorOf(admin), { email: String(formData.get("email") ?? ""), target });
    revalidatePath("/admin/import-export");
    return { ok: "Linked." };
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    throw error;
  }
}

/** Admin → Import/Export → Grader email links → Remove. */
export async function removeGraderLinkAction(_prev: LinkState, formData: FormData): Promise<LinkState> {
  const admin = await requireAdmin();
  const id = Number(formData.get("linkId"));
  if (!Number.isSafeInteger(id) || id <= 0) return { error: "Invalid link" };
  try {
    removeGraderLink(getDb(), actorOf(admin), id);
    revalidatePath("/admin/import-export");
    return { ok: "Link removed. The next sync or upload keeps those rows under the sheet's email." };
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    throw error;
  }
}

/** Admin → Import/Export → Grader email links → a sign-in suggestion → Link or Dismiss (S26b). */
export async function resolveLinkSuggestionAction(_prev: LinkState, formData: FormData): Promise<LinkState> {
  const admin = await requireAdmin();
  const id = Number(formData.get("suggestionId"));
  const decision = formData.get("decision");
  if (!Number.isSafeInteger(id) || id <= 0 || (decision !== "link" && decision !== "dismiss")) return { error: "Invalid suggestion" };
  try {
    if (decision === "link") confirmLinkSuggestion(getDb(), actorOf(admin), id);
    else dismissLinkSuggestion(getDb(), actorOf(admin), id);
    revalidatePath("/admin/import-export");
    return { ok: decision === "link" ? "Linked — their rows from this email are now theirs." : "Dismissed — the rows stay under the sheet's email." };
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    throw error;
  }
}
