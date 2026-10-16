"use server";

import { revalidatePath } from "next/cache";
import type { PublishState } from "@/components/publish/PublishApply";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { kickMailWorker } from "@/lib/mail/worker";
import { markAccessExpired } from "@/lib/moodle/access/connections";
import { publishAccess, publishAccessCandidates } from "@/lib/moodle/access/service";
import { MoodleAccessError, MoodleAuthError } from "@/lib/moodle/errors";
import { loadTask } from "@/lib/allocation/access";
import { applyPublish } from "@/lib/publish/apply";
import { assertReviewer } from "@/lib/review/reviewer";
import { setPublishMinMeetingScore, setPublishRequiresMeeting } from "@/lib/publish/settings";
import { WORKFLOW_STATES, type WorkflowState } from "@/lib/publish/types";
import { publishPort, taskAssignment } from "../../_lib/publish-moodle";
import { moodleErrorMessage } from "../../_lib/sync";

function id(value: unknown): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new DomainError("invalid_id", "Invalid id");
  return n;
}

/**
 * Review → Publish (S46): send the selected students (or the one a Retry names). `applyPublish` re-checks that the actor
 * is the reviewing admin and sends only rows that are still sendable, so a stale page can't publish a held student.
 * The grades go out with the first working Moodle connection: the admin's own, else another connected admin's — an
 * account Moodle refuses as expired is marked so and the next one is tried.
 */
export async function publishAction(_prev: PublishState, formData: FormData): Promise<PublishState> {
  const admin = await requireAdmin();
  const db = getDb();
  const actor = actorOf(admin);
  try {
    const taskId = id(formData.get("taskId"));
    const single = formData.get("studentId");
    const studentIds = single ? [id(single)] : formData.getAll("studentIds").map(id);
    if (studentIds.length === 0) return { error: "Select at least one student to publish." };
    // only the course's reviewing admin gets this far: nobody else may make Moodle calls with an admin's token
    const courseId = loadTask(db, taskId).courseId;
    if (courseId === null) throw new DomainError("task_without_course", "Task is not attached to a course");
    assertReviewer(db, actor, courseId);
    publishAccess(db, actor); // throws the "connect Moodle" message when nobody's connection works
    const expectedScores = new Map(
      formData.getAll("expect").flatMap((v) => {
        const [sid, score] = String(v).split(":").map(Number);
        return Number.isSafeInteger(sid) && Number.isFinite(score) ? [[sid, score] as const] : [];
      }),
    );
    const workflow = String(formData.get("workflowState") ?? "");
    const total = { sent: 0, failed: 0, dryRun: 0, stale: 0, failures: [] as { name: string; error: string }[] };
    let refused: string | null = null;
    for (const access of publishAccessCandidates(db, actor)) {
      const port = publishPort(access.token);
      let assignment;
      try {
        // the assignment is read fresh (grade maximum, marking workflow); the dry run itself then makes no request
        assignment = await taskAssignment(db, taskId, port);
      } catch (error) {
        if (!(error instanceof MoodleAuthError || error instanceof MoodleAccessError)) throw error;
        if (error instanceof MoodleAuthError && markAccessExpired(db, access.userId)) kickMailWorker();
        refused = `${access.name}'s Moodle account was refused: ${error.message}`;
        continue;
      }
      const result = await applyPublish(db, actor, {
        taskId,
        assignment,
        port,
        includeAdjustments: formData.get("adjust") === "1",
        workflowState: (WORKFLOW_STATES as readonly string[]).includes(workflow) ? (workflow as WorkflowState) : "",
        studentIds,
        expectedScores: expectedScores.size ? expectedScores : undefined,
        moodleAccount: { userId: access.userId, via: access.via },
      });
      total.sent += result.sent;
      total.failed += result.failed;
      total.dryRun += result.dryRun;
      total.stale = result.stale;
      total.failures.push(...result.results.filter((r) => r.status === "failed").map((r) => ({ name: r.name, error: r.error ?? "" })));
      if (result.accountRefused) {
        // Moodle refused the account mid-run: the rest goes out with the next connected admin's (sent ones are skipped)
        if (result.accountRefused.kind === "auth" && markAccessExpired(db, access.userId)) kickMailWorker();
        refused = `${access.name}'s Moodle account was refused: ${result.accountRefused.message}`;
        continue;
      }
      revalidatePath("/admin/review");
      return {
        result: {
          mode: result.mode,
          sent: total.sent,
          failed: total.failed,
          dryRun: total.dryRun,
          skipped: result.skipped,
          stopped: result.stopped,
          failures: total.failures,
          via: access.via === "fallback" ? access.name : undefined,
          stale: total.stale || undefined,
        },
      };
    }
    revalidatePath("/admin/review");
    const done = total.sent > 0 ? ` ${total.sent} were sent before that.` : "";
    return { error: `${refused ?? "No connected Moodle account could publish."} No other admin's Moodle account works; reconnect one in Admin → Moodle connection.${done}` };
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    return { error: moodleErrorMessage(error) };
  }
}

export type MeetingSwitchResult = { ok?: true; error?: string };

/** The minimum TA rating that goes with the switch (null: any rating; reviewing admin only; audited). */
export async function setMinMeetingScoreAction(courseId: number, min: number | null): Promise<MeetingSwitchResult> {
  const admin = await requireAdmin();
  try {
    setPublishMinMeetingScore(getDb(), actorOf(admin), id(courseId), min === null ? null : Number(min));
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    throw error;
  }
  revalidatePath("/admin/review");
  return { ok: true };
}

/** The "Only students who attended a TA meeting" switch (reviewing admin only; audited). */
export async function setMeetingRequirementAction(courseId: number, on: boolean): Promise<MeetingSwitchResult> {
  const admin = await requireAdmin();
  try {
    setPublishRequiresMeeting(getDb(), actorOf(admin), id(courseId), Boolean(on));
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    throw error;
  }
  revalidatePath("/admin/review");
  return { ok: true };
}
