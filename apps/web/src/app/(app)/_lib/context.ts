import "server-only";
import { asc, eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { compareTasks } from "@/lib/allocation/rotation";
import { DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { type Course, courses, type Task, tasks } from "@/lib/db/schema";

export const COURSE_COOKIE = "rg_course";

/** Active courses first (newest first), then archived ones. */
export function listCourses(): Course[] {
  const all = getDb().select().from(courses).orderBy(asc(courses.id)).all();
  return [...all].sort((a, b) => Number(a.status === "archived") - Number(b.status === "archived") || b.id - a.id);
}

/** The course chosen in the top-bar switcher (cookie), else the newest active course; null when none exists. */
export const currentCourse = cache(async (): Promise<Course | null> => {
  const all = listCourses();
  const wanted = Number((await cookies()).get(COURSE_COOKIE)?.value);
  return all.find((c) => c.id === wanted) ?? all[0] ?? null;
});

/** Live (not removed from Moodle) tasks of a course, in course order. */
export function courseTasks(courseId: number): Task[] {
  return getDb()
    .select()
    .from(tasks)
    .where(eq(tasks.courseId, courseId))
    .all()
    .filter((t) => !t.removedAt)
    .sort(compareTasks);
}

/** Parse a `[task]` route segment (numeric id) or 404. */
export function taskIdParam(value: string): number {
  const id = Number(value);
  if (!/^\d{1,9}$/.test(value) || !Number.isSafeInteger(id) || id <= 0) notFound();
  return id;
}

/** Map lib errors to the right response: unknown task/student → 404; everything else rethrows. */
export function notFoundOn(error: unknown): never {
  if (error instanceof DomainError && /not_found$/.test(error.code)) notFound();
  throw error;
}

/** "IAS0220 · 2026 Autumn" from the Moodle course name ("IAS0220_EN_2026_sügis") and the derived term. */
export function courseLabel(course: Pick<Course, "name" | "term">): string {
  const code = course.name.split(/[_\s]/)[0] || course.name;
  return course.term ? `${code} · ${course.term}` : course.name;
}
