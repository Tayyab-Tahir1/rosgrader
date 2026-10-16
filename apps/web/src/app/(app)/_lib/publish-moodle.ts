import "server-only";
import { eq } from "drizzle-orm";
import { DomainError } from "@/lib/auth/types";
import { type Db, dataDir } from "@/lib/db/db";
import { courses, tasks } from "@/lib/db/schema";
import { isE2eSeamEnabled } from "@/lib/env/e2e-seam";
import { moodleClientFromEnv } from "@/lib/moodle/client";
import { moodlePort } from "@/lib/publish/moodle-port";
import { fakePublishPort } from "@/lib/publish/testing/fake-port";
import type { AssignmentInfo, PublishPort } from "@/lib/publish/types";

/**
 * The Moodle side of Publish for the acting admin: their own token against the real site, or — in the hermetic e2e run
 * only (E2E_FAKE_MOODLE_PUBLISH=1 with isE2eSeamEnabled: never in production) — an in-memory Moodle.
 */
export function publishPort(token: string): PublishPort {
  if (isE2eSeamEnabled() && process.env.E2E_FAKE_MOODLE_PUBLISH === "1") return fakePublishPort(dataDir());
  return moodlePort(moodleClientFromEnv(), token);
}

/** The Moodle assignment behind a task (grade maximum / scale, marking workflow), read with the given port's token. */
export async function taskAssignment(db: Db, taskId: number, port: PublishPort): Promise<AssignmentInfo> {
  const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task || task.courseId === null || task.assignId === null) throw new DomainError("not_linked", "This task is not linked to a Moodle assignment yet.");
  const course = db.select().from(courses).where(eq(courses.id, task.courseId)).get()!;
  return port.assignment(course.moodleCourseId, task.assignId);
}
