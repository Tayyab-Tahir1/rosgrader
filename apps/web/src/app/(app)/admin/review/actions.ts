"use server";

import { revalidatePath } from "next/cache";
import type { SubmitResult } from "@/components/workspace/SheetHost";
import { actorOf, requireUser } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { appendApproved, approveAll, approveGrade, editAndApprove, remindMe, returnGrade } from "@/lib/review/review";
import { responsesSheet } from "../../_lib/sheets";
import type { Answers } from "@/lib/rubrics/model";

export type ReviewActionResult = { ok?: true; error?: string; message?: string };

/**
 * Every action here only forwards to `lib/review`, which re-checks that the signed-in user is the course's
 * effective reviewer, that the course is writable and that the grade is still current — a direct POST by another
 * admin or a grader is refused there, whatever the page showed.
 */
function refusal(error: unknown): { error: string } {
  if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
  throw error;
}

function refresh(taskId?: number) {
  revalidatePath("/admin/review");
  revalidatePath("/", "layout");
  if (taskId) revalidatePath(`/queue/${taskId}`);
}

/**
 * `expectedFinal` and `expectedHash` are what the reviewer's page showed: the server refuses if the grade is no longer that.
 * `keepOlderSheet`: accept a grade made with an older sheet version on that version (S51).
 */
export async function approveAction(gradeId: number, expectedFinal: number, expectedHash: string, keepOlderSheet = false): Promise<ReviewActionResult> {
  const user = await requireUser();
  try {
    const r = approveGrade(getDb(), actorOf(user), Number(gradeId), { final: Number(expectedFinal), feedbackHash: String(expectedHash) }, new Date(), { keepOlderSheet: keepOlderSheet === true });
    if (r.appendPending) await appendApproved(getDb(), [r.gradeId], responsesSheet);
  } catch (error) {
    return refusal(error);
  }
  refresh();
  return { ok: true };
}

/** `regrade`: the grader regrades it with the task's current sheet version (S51). */
export async function returnAction(gradeId: number, note: string, regrade = false): Promise<ReviewActionResult> {
  const user = await requireUser();
  try {
    returnGrade(getDb(), actorOf(user), Number(gradeId), String(note ?? ""), new Date(), { regrade: regrade === true });
  } catch (error) {
    return refusal(error);
  }
  refresh();
  return { ok: true };
}

/** "Edit and approve": saves the edited sheet as a new version of the grader's grade and approves it. */
export async function editApproveAction(taskId: number, studentId: number, openedGradeId: number, expectedFinal: number, expectedHash: string, answers: Answers, versionId: number): Promise<SubmitResult> {
  const user = await requireUser();
  let result;
  try {
    result = editAndApprove(getDb(), actorOf(user), { taskId: Number(taskId), studentId: Number(studentId), answers, rubricVersionId: Number(versionId), confirmResubmit: true, openedGradeId: Number(openedGradeId), expected: { final: Number(expectedFinal), feedbackHash: String(expectedHash) } });
  } catch (error) {
    return refusal(error);
  }
  if (result.appendPending) await appendApproved(getDb(), [result.grade.id], responsesSheet);
  revalidatePath(`/review/${taskId}/${studentId}`);
  refresh(Number(taskId));
  return { ok: true, points: result.points };
}

/**
 * `shown` is exactly the list the dialog displayed (id, final score and text hash of each grade); `acceptOlderSheet`: the
 * reviewer ticked "also approve the grades made with an older sheet version" and those are in `shown` (S51).
 */
export async function approveAllAction(taskId: number, shown: { gradeId: number; final: number; feedbackHash: string }[], acceptOlderSheet = false): Promise<ReviewActionResult> {
  const user = await requireUser();
  try {
    const list = (Array.isArray(shown) ? shown : []).map((s) => ({ gradeId: Number(s.gradeId), final: Number(s.final), feedbackHash: String(s.feedbackHash) }));
    const r = approveAll(getDb(), actorOf(user), Number(taskId), list, new Date(), { acceptOlderSheet: acceptOlderSheet === true });
    await appendApproved(getDb(), r.appendIds, responsesSheet);
    refresh(Number(taskId));
    const kept = r.acceptedOlderSheet > 0 ? ` (${r.acceptedOlderSheet} kept on their older sheet version)` : "";
    return { ok: true, message: `Approved ${r.approved} grade${r.approved === 1 ? "" : "s"}${kept}; ${r.held} need${r.held === 1 ? "s" : ""} a look.` };
  } catch (error) {
    return refusal(error);
  }
}

export async function remindMeAction(courseId: number): Promise<ReviewActionResult> {
  const user = await requireUser();
  try {
    const r = remindMe(getDb(), actorOf(user), Number(courseId));
    refresh();
    return { ok: true, message: r.count === 0 ? "Nothing is waiting for you." : r.queued ? `A reminder about ${r.count} grade${r.count === 1 ? "" : "s"} is on its way.` : "You were already reminded today." };
  } catch (error) {
    return refusal(error);
  }
}
