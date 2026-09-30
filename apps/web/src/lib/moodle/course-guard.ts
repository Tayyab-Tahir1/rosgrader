import { eq } from "drizzle-orm";
import { DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { type Course, courses, tasks } from "@/lib/db/schema";

type Reader = Pick<Db, "select">;

/** Archived courses are read-only: every mutating course-scoped function calls this first. */
export function assertCourseWritable(db: Reader, courseId: number): Course {
  const course = db.select().from(courses).where(eq(courses.id, courseId)).get();
  if (!course) throw new DomainError("course_not_found", "Course not found");
  if (course.status === "archived") {
    throw new DomainError("course_archived", `Course "${course.name}" is archived and read-only`);
  }
  return course;
}

/** Same rule, addressed through a task (submissions, allocations and grades all hang off a task). */
export function assertTaskWritable(db: Reader, taskId: number): Course {
  const task = db.select({ courseId: tasks.courseId }).from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task) throw new DomainError("task_not_found", "Task not found");
  if (task.courseId === null) throw new DomainError("task_without_course", "Task is not attached to a course");
  return assertCourseWritable(db, task.courseId);
}
