"use server";

import { revalidatePath } from "next/cache";
import type { AnalyseResult } from "@/components/workspace/AnalysisRunner";
import { actorOf, requireUser } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { checkerClientFromEnv } from "@/lib/checker-client/client";
import { dataDir, getDb } from "@/lib/db/db";
import { ensureAnalysis } from "@/lib/grades/analysis";
import { MoodleClient } from "@/lib/moodle/client";
import { ownMoodleToken } from "../../../_lib/sync";

/** Run (or re-run) the checker for this student; only the holder of the student or an admin. */
export async function analyseAction(taskId: number, studentId: number, force: boolean): Promise<AnalyseResult> {
  const user = await requireUser();
  try {
    const r = await ensureAnalysis(
      // no MOODLE_URL (dev): only already-cached files can be analysed
      { db: getDb(), moodle: new MoodleClient({ baseUrl: process.env.MOODLE_URL || "https://moodle.invalid" }), checker: checkerClientFromEnv(), dataDir: dataDir() },
      actorOf(user),
      Number(taskId),
      Number(studentId),
      ownMoodleToken(user) ?? "",
      { force: Boolean(force) },
    );
    revalidatePath(`/review/${taskId}/${studentId}`);
    return { state: r.state, message: r.state === "failed" ? r.message : undefined };
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { state: "failed", message: error.message };
    return { state: "failed", message: error instanceof Error ? error.message : "The analysis failed" };
  }
}
