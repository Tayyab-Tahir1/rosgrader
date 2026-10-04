import { and, eq } from "drizzle-orm";
import { type Actor, AccessDeniedError, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, courses, grades, type Task, tasks, type User, users } from "@/lib/db/schema";

type Reader = Pick<Db, "select">;

/** Re-read the actor: deactivated users and demoted admins lose access immediately. */
export function activeUser(db: Reader, actor: Actor): User {
  const user = db.select().from(users).where(eq(users.id, actor.id)).get();
  if (!user || !user.active) throw new AccessDeniedError("Your account is not active");
  return user;
}

/** A task the actor may look at: it exists and belongs to a course. */
export function loadTask(db: Reader, taskId: number): Task & { courseStatus: "active" | "archived" } {
  if (!Number.isSafeInteger(taskId) || taskId <= 0) throw new DomainError("task_not_found", "Task not found");
  const row = db
    .select({ task: tasks, courseStatus: courses.status })
    .from(tasks)
    .innerJoin(courses, eq(courses.id, tasks.courseId))
    .where(eq(tasks.id, taskId))
    .get();
  if (!row) throw new DomainError("task_not_found", "Task not found");
  return { ...row.task, courseStatus: row.courseStatus };
}

/**
 * S27d: allocations change only on a task that can still be graded — not removed from Moodle, course not archived.
 * Every allocation mutation (distribute, reassign, drop) calls this inside its transaction.
 */
export function assertTaskAssignable(db: Reader, taskId: number): Task & { courseId: number; courseStatus: "active" | "archived" } {
  const task = loadTask(db, taskId);
  if (task.courseId === null) throw new DomainError("task_not_found", "Task not found");
  if (task.courseStatus === "archived") throw new DomainError("course_archived", "The course is archived; its allocations can no longer change");
  if (task.removedAt !== null) throw new DomainError("task_removed", "This assignment was removed from Moodle; its allocations can no longer change");
  return { ...task, courseId: task.courseId };
}

export type StudentAccess =
  /** Admins see every student. */
  | { via: "admin"; user: User }
  /** The student is allocated to this grader for the task. */
  | { via: "allocated"; user: User }
  /** Not (or no longer) allocated, but this grader gave the current grade — read-only history. */
  | { via: "history"; user: User };

/**
 * PLAN §6 "Access control": graders reach only students allocated to them (plus their own earlier grades,
 * read-only); admins reach everyone. Every page, action and file route for a task × student calls this.
 */
export function assertStudentAccess(db: Reader, actor: Actor, taskId: number, studentId: number): StudentAccess {
  const user = activeUser(db, actor);
  if (user.role === "admin") return { via: "admin", user };
  const allocated = db
    .select({ id: allocations.id })
    .from(allocations)
    .where(and(eq(allocations.taskId, taskId), eq(allocations.studentId, studentId), eq(allocations.graderId, user.id)))
    .get();
  if (allocated) return { via: "allocated", user };
  const own = db
    .select({ id: grades.id })
    .from(grades)
    .where(and(eq(grades.taskId, taskId), eq(grades.studentId, studentId), eq(grades.graderId, user.id), eq(grades.isCurrent, true)))
    .get();
  if (own) return { via: "history", user };
  throw new AccessDeniedError("This student is not allocated to you");
}
