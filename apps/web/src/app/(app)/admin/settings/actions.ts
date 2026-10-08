"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { GoLiveState } from "@/components/safety/GoLiveDialog";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { setAiDefaults } from "@/lib/ai/vault";
import { sweepSheetRows } from "../../_lib/background";
import { goLive, goSafe } from "@/lib/safety/mode";
import { setReviewer } from "@/lib/review/reviewer";
import { setSignInOption } from "@/lib/auth/signin-options";
import { autoDistributeCourse, setAutoDistribute } from "@/lib/allocation/auto";
import { kickMailWorker } from "@/lib/mail/worker";
import { refreshReference, setReferenceToken, setReferenceUrl } from "@/lib/reference/store";

function courseIdOf(formData: FormData): number {
  const courseId = Number(formData.get("courseId"));
  if (!Number.isSafeInteger(courseId) || courseId <= 0) throw new DomainError("course_not_found", "Course not found");
  return courseId;
}

/** S41 Admin → Settings → Reference solutions: the course's GitHub repository link ("" turns it off). */
export async function setReferenceUrlAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  try {
    setReferenceUrl(getDb(), actorOf(admin), courseIdOf(formData), String(formData.get("url") ?? ""));
  } catch (error) {
    if (!(error instanceof DomainError) && !(error instanceof AccessDeniedError)) throw error;
    redirect(`/admin/settings?referror=${encodeURIComponent(error.message)}#reference`);
  }
  revalidatePath("/admin", "layout");
  redirect("/admin/settings?ref=saved#reference");
}

/**
 * S42: save the course's access token for a private repository (or remove it), then check the repository at once, so
 * the admin sees straight away whether the token works.
 */
export async function setReferenceTokenAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const remove = formData.get("remove") === "1";
  let files = 0;
  try {
    const courseId = courseIdOf(formData);
    setReferenceToken(getDb(), actorOf(admin), courseId, remove ? null : String(formData.get("token") ?? ""));
    if (!remove) files = (await refreshReference(getDb(), courseId)).fileCount;
  } catch (error) {
    if (!(error instanceof DomainError) && !(error instanceof AccessDeniedError)) throw error;
    revalidatePath("/admin", "layout");
    redirect(`/admin/settings?referror=${encodeURIComponent(error.message)}#reference`);
  }
  revalidatePath("/admin", "layout");
  redirect(remove ? "/admin/settings?ref=token-removed#reference" : `/admin/settings?ref=refreshed&files=${files}#reference`);
}

/** "Refresh now": download the repository's current files (only what changed since the last check). */
export async function refreshReferenceAction(formData: FormData): Promise<void> {
  await requireAdmin();
  let files = 0;
  try {
    files = (await refreshReference(getDb(), courseIdOf(formData))).fileCount;
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    redirect(`/admin/settings?referror=${encodeURIComponent(error.message)}#reference`);
  }
  revalidatePath("/admin", "layout");
  redirect(`/admin/settings?ref=refreshed&files=${files}#reference`);
}

export async function goLiveAction(_prev: GoLiveState, formData: FormData): Promise<GoLiveState> {
  const admin = await requireAdmin();
  try {
    goLive(getDb(), actorOf(admin), { confirm: String(formData.get("confirm") ?? ""), discardTestGrades: formData.get("discard") === "on" });
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    throw error;
  }
  await sweepSheetRows(); // rows held back while safe go out now
  revalidatePath("/", "layout");
  redirect("/admin/settings?switched=live");
}

export async function goSafeAction(): Promise<void> {
  const admin = await requireAdmin();
  try {
    goSafe(getDb(), actorOf(admin));
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
  }
  revalidatePath("/", "layout");
  redirect("/admin/settings?switched=safe");
}

/** Course-wide default AI provider/model (a preference; graders still use their own keys, which admins never see). */
export async function setAiDefaultsAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  try {
    setAiDefaults(getDb(), actorOf(admin), { provider: String(formData.get("provider") ?? "") || null, model: String(formData.get("model") ?? "") || null });
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    redirect(`/admin/settings?aierror=${encodeURIComponent(error.message)}`);
  }
  revalidatePath("/admin/settings");
  redirect("/admin/settings?ai=saved");
}

/** Pick the reviewing admin of a course (first admin only; empty = the first admin reviews). */
export async function setReviewerAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const courseId = Number(formData.get("courseId"));
  const raw = String(formData.get("reviewer") ?? "");
  try {
    if (!Number.isSafeInteger(courseId) || courseId <= 0) throw new DomainError("course_not_found", "Course not found");
    setReviewer(getDb(), actorOf(admin), courseId, raw === "" ? null : Number(raw));
  } catch (error) {
    if (!(error instanceof DomainError) && !(error instanceof AccessDeniedError)) throw error;
    redirect(`/admin/settings?reviewerror=${encodeURIComponent(error.message)}#reviewer`);
  }
  revalidatePath("/", "layout");
  redirect("/admin/settings?reviewer=saved#reviewer");
}

/**
 * Admin → Settings → Automatic distribution: switch it for a course (any admin; audited). Switching on hands out what
 * already waits right away, so the admin sees the result instead of waiting for the next 15-minute pass.
 */
export async function setAutoDistributeAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const courseId = Number(formData.get("courseId"));
  const on = formData.get("enabled") === "1";
  let assigned = 0;
  try {
    if (!Number.isSafeInteger(courseId) || courseId <= 0) throw new DomainError("course_not_found", "Course not found");
    setAutoDistribute(getDb(), actorOf(admin), courseId, on);
    if (on) assigned = autoDistributeCourse(getDb(), courseId);
  } catch (error) {
    if (!(error instanceof DomainError) && !(error instanceof AccessDeniedError)) throw error;
    redirect(`/admin/settings?autoerror=${encodeURIComponent(error.message)}#distribution`);
  }
  if (assigned > 0) kickMailWorker();
  revalidatePath("/", "layout");
  redirect(`/admin/settings?auto=${on ? `on&assigned=${assigned}` : "off"}#distribution`);
}

/** Admin → Settings → Sign-in options: password sign-in (relay) and the guided step, each on/off (audited). */
export async function setSignInOptionAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const option = String(formData.get("option") ?? "");
  if (option !== "password" && option !== "guided") redirect("/admin/settings#signin");
  setSignInOption(getDb(), actorOf(admin), option, formData.get("enabled") === "1");
  revalidatePath("/", "layout");
  redirect("/admin/settings?signin=saved#signin");
}
