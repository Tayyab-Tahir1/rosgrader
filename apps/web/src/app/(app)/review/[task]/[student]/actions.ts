"use server";

import { revalidatePath } from "next/cache";
import type { AiPanelResult } from "@/components/ai/types";
import type { AnalyseResult } from "@/components/workspace/AnalysisRunner";
import type { FetchFilesResult } from "@/components/workspace/FilesFetcher";
import type { SubmitResult } from "@/components/workspace/SheetHost";
import { assertStudentAccess } from "@/lib/allocation/access";
import { actorOf, requireUser } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { checkerClientFromEnv } from "@/lib/checker-client/client";
import { eq } from "drizzle-orm";
import { dataDir, getDb } from "@/lib/db/db";
import { grades, tasks } from "@/lib/db/schema";
import { ensureAnalysis, ensureSubmissionFiles } from "@/lib/grades/analysis";
import { saveGrade, saveGradeDraft } from "@/lib/grades/save";
import { getSafetyMode } from "@/lib/safety/mode";
import { appendGradeToSheet, sheetRetryable } from "@/lib/grades/sheet-append";
import { gatherReviewMaterial } from "@/lib/ai/gather";
import type { StoredAiRun } from "@/lib/ai/run-types";
import { currentAiRun, keepAiRun, keptView, onceAtATime, recentAutoFailure, rememberAutoFailure } from "@/lib/ai/runs";
import { requestSuggestions } from "@/lib/ai/suggest";
import { usageSummary } from "@/lib/ai/vault";
import { AiProviderError } from "@/lib/ai/providers";
import { MoodleClient } from "@/lib/moodle/client";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import type { StudentCodeLookupResult } from "@/components/rubric/StudentCodeField";
import { fetchStudentCode } from "@/lib/moodle/student-code-lookup";
import type { Answers } from "@/lib/rubrics/model";
import { responsesSheet } from "../../../_lib/sheets";
import type { MoodleAccess } from "@/lib/moodle/access/connections";
import { serviceAccess } from "@/lib/moodle/access/service";
import { expireAccess } from "../../../_lib/sync";

function refusal(error: unknown): { error: string } {
  if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
  throw error;
}

/** The course's service access (a connected admin's); graders need no Moodle access of their own. */
function courseAccess(taskId: number): MoodleAccess | null {
  const courseId = getDb().select({ courseId: tasks.courseId }).from(tasks).where(eq(tasks.id, taskId)).get()?.courseId;
  return courseId ? serviceAccess(getDb(), courseId) : null;
}

/** Run (or re-run) the checker for this student; only the holder of the student or an admin. */
export async function analyseAction(taskId: number, studentId: number, force: boolean): Promise<AnalyseResult> {
  const user = await requireUser();
  try {
    // Without any access only cached files are analysed; otherwise ensureAnalysis answers "waiting" without calling Moodle.
    const access = courseAccess(Number(taskId));
    const r = await ensureAnalysis(
      // no MOODLE_URL (dev): only already-cached files can be analysed
      { db: getDb(), moodle: new MoodleClient({ baseUrl: process.env.MOODLE_URL || "https://moodle.invalid" }), checker: checkerClientFromEnv(), dataDir: dataDir() },
      actorOf(user),
      Number(taskId),
      Number(studentId),
      access?.token ?? null,
      { force: Boolean(force) },
    );
    if (r.state === "failed" && r.reason === "moodle_auth" && access) expireAccess(access);
    revalidatePath(`/review/${taskId}/${studentId}`);
    return { state: r.state, message: r.state === "failed" ? r.message : undefined };
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { state: "failed", message: error.message };
    console.error("analyseAction", { taskId, studentId }, error);
    return { state: "failed", message: "The analysis failed (internal error) — try again, or tell an admin if it keeps failing" };
  }
}

/**
 * S18: download the student's files as soon as the review page opens (spec or not, checker up or not). Admins in
 * view / review mode too — nothing is marked opened here; read-only history gets only what is cached.
 */
export async function fetchFilesAction(taskId: number, studentId: number): Promise<FetchFilesResult> {
  const user = await requireUser();
  try {
    const access = courseAccess(Number(taskId));
    const r = await ensureSubmissionFiles(
      { db: getDb(), moodle: new MoodleClient({ baseUrl: process.env.MOODLE_URL || "https://moodle.invalid" }), dataDir: dataDir(), access: () => access },
      actorOf(user),
      Number(taskId),
      Number(studentId),
    );
    if (r.state === "failed" && r.reason === "moodle_auth" && access) expireAccess(access);
    revalidatePath(`/review/${taskId}/${studentId}`);
    return { state: r.state, message: r.state === "failed" ? r.message : undefined };
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { state: "failed", message: error.message };
    console.error("fetchFilesAction", { taskId, studentId }, error instanceof Error ? error.name : "unknown");
    return { state: "failed", message: "The files could not be downloaded (internal error) — reload the page, or tell an admin if it keeps failing" };
  }
}

/** Server-side draft autosave (per grader × student). */
export async function saveDraftAction(taskId: number, studentId: number, answers: unknown): Promise<{ ok?: boolean; error?: string }> {
  const user = await requireUser();
  try {
    saveGradeDraft(getDb(), actorOf(user), Number(taskId), Number(studentId), answers);
    return { ok: true };
  } catch (error) {
    return refusal(error);
  }
}

/**
 * S44 "Get from Moodle" on the sheet's Student field: a student with no code on record — read it from Moodle (the
 * profile's ID number, the submitted files' names). Only the holder of the student or an admin.
 */
export async function fetchStudentCodeAction(taskId: number, studentId: number): Promise<StudentCodeLookupResult> {
  const user = await requireUser();
  try {
    const moodle = () => new MoodleClient({ baseUrl: process.env.MOODLE_URL || "https://moodle.invalid" });
    const found = await fetchStudentCode(getDb(), actorOf(user), Number(taskId), Number(studentId), moodle, { onMoodleAuthFailure: expireAccess });
    revalidatePath(`/review/${taskId}/${studentId}`);
    return found;
  } catch (error) {
    return refusal(error);
  }
}

/** Submit: validate + score + save in one transaction, then (optionally) append to the responses sheet. */
export async function submitGradeAction(taskId: number, studentId: number, answers: Answers, versionId: number, confirmResubmit: boolean): Promise<SubmitResult> {
  const user = await requireUser();
  let result;
  try {
    result = saveGrade(getDb(), actorOf(user), {
      taskId: Number(taskId),
      studentId: Number(studentId),
      answers,
      rubricVersionId: Number(versionId),
      confirmResubmit: Boolean(confirmResubmit),
    });
  } catch (error) {
    return refusal(error);
  }
  // the responses-sheet row goes out when the reviewing admin approves the grade, not now
  const sheet = result.appendPending ? "after approval" : "not sent";
  revalidatePath(`/review/${taskId}/${studentId}`);
  revalidatePath(`/queue/${taskId}`);
  return { ok: true, points: result.points, sheet };
}

/**
 * Retry a failed responses-sheet append of the current grade, or reconcile an ambiguous one (look for the row
 * first, append only if it is not there): the grader who saved it, or an admin.
 */
export async function retrySheetAction(taskId: number, studentId: number, gradeId: number): Promise<{ ok?: boolean; error?: string }> {
  const user = await requireUser();
  const db = getDb();
  const g = db.select().from(grades).where(eq(grades.id, Number(gradeId))).get();
  if (!g || g.taskId !== Number(taskId) || g.studentId !== Number(studentId) || (user.role !== "admin" && g.graderId !== user.id)) return { error: "Not allowed" };
  try {
    assertStudentAccess(db, actorOf(user), g.taskId, g.studentId);
    assertTaskWritable(db, g.taskId);
  } catch (error) {
    return refusal(error);
  }
  if (!sheetRetryable(g, new Date(), getSafetyMode(db).mode === "live")) return { error: g.isCurrent ? "The row is already in the sheet or being sent" : "A newer grade replaced this one" };
  const outcome = await appendGradeToSheet(db, g.id, responsesSheet);
  revalidatePath(`/review/${taskId}/${studentId}`);
  if (outcome.status === "appended") return { ok: true };
  if (outcome.status === "unknown") return { error: `It may already be in the sheet, and the sheet could not be checked (${outcome.error}) — try again later` };
  return { error: outcome.status === "failed" ? outcome.error : outcome.reason };
}

/**
 * S40 AI run: the sheet's rows with options, asked with the grader's own provider key — the rows that need the grader
 * and the checker's own answers to cross-check. Personal data is redacted before anything is sent; the answer is
 * validated against each row's options and kept per task, student and grader (lib/ai/runs); the sheet decides what to
 * fill (lib/rubrics/ai-fill). `automatic` is the first-open run: never with screenshots, answered from the kept run
 * when one exists for the current analysis, and not repeated for an hour after it failed (Run again always asks).
 */
export async function aiSuggestAction(taskId: number, studentId: number, opts: { screenshots?: boolean; automatic?: boolean }): Promise<AiPanelResult> {
  const user = await requireUser();
  try {
    const db = getDb();
    const material = await gatherReviewMaterial(db, dataDir(), actorOf(user), Number(taskId), Number(studentId));
    const key = { taskId: Number(taskId), studentId: Number(studentId), userId: user.id };
    const run = async (screenshots: boolean): Promise<AiPanelResult> => {
      const r = await requestSuggestions(db, {
        userId: user.id,
        taskTitle: material.taskTitle,
        rows: material.rows,
        files: material.files,
        screenshots: material.screenshots,
        ctx: material.ctx,
        instructions: material.instructions,
        reference: material.reference,
        sendScreenshots: screenshots,
      });
      const result: StoredAiRun = {
        suggestions: r.suggestions.map((s) => ({
          key: material.keyByRowId[s.rowKeyNorm]?.key ?? s.rowKeyNorm,
          title: material.keyByRowId[s.rowKeyNorm]?.title ?? s.rowKeyNorm,
          option: s.suggestedOption,
          confidence: s.confidence,
          reason: s.reason,
        })),
        rejected: r.rejected,
        notes: [...material.notes, ...r.trimmed],
        provider: r.provider,
        model: r.model,
        imagesSent: r.imagesSent,
      };
      const kept = keepAiRun(db, key, { version: material.version, analysisRunId: material.analysisRunId }, result);
      const usage = usageSummary(db, user.id);
      return { ...keptView(kept), modelSwitch: r.modelSwitch, usage: { requests: usage.requests, last24h: usage.last24h } };
    };
    if (!opts?.automatic) return await onceAtATime(key, () => run(Boolean(opts?.screenshots)), "manual");
    return await onceAtATime(key, async () => {
      const kept = currentAiRun(db, key, material.version);
      if (kept) return keptView(kept);
      const failed = recentAutoFailure(key, material.version);
      if (failed) return { error: `${failed} (from the automatic check earlier — Run again tries once more)` };
      try {
        return await run(false);
      } catch (error) {
        if (error instanceof DomainError || error instanceof AiProviderError) rememberAutoFailure(key, material.version, error.message);
        throw error;
      }
    });
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError || error instanceof AiProviderError) return { error: error.message };
    console.error("aiSuggestAction", { taskId, studentId }, error instanceof Error ? error.message : "unknown");
    return { error: "The AI answers could not be fetched (internal error)." };
  }
}
