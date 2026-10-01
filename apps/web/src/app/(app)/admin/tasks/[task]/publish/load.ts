import "server-only";
import { eq } from "drizzle-orm";
import { DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courses, tasks } from "@/lib/db/schema";
import type { AssignmentInfo, PublishPort } from "@/lib/publish/types";

/** The Moodle assignment behind a task (grade maximum / scale, marking workflow), read with the admin's token. */
export async function taskAssignment(db: Db, taskId: number, port: PublishPort): Promise<AssignmentInfo> {
  const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task || task.courseId === null || task.assignId === null) throw new DomainError("not_linked", "This task is not linked to a Moodle assignment yet.");
  const course = db.select().from(courses).where(eq(courses.id, task.courseId)).get()!;
  return port.assignment(course.moodleCourseId, task.assignId);
}
