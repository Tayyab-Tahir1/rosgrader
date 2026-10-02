import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { activeAdmins, seniorAdminId } from "@/lib/auth/admin-rules";
import { assertAdmin } from "@/lib/auth/authorize";
import { baseUrl } from "@/lib/auth/invites";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courses, type User, users } from "@/lib/db/schema";
import { enqueueMail } from "@/lib/mail/outbox";
import { assertCourseWritable } from "@/lib/moodle/course-guard";

type Reader = Pick<Db, "select">;

export interface EffectiveReviewer {
  id: number;
  fullName: string;
  email: string;
  /** The admin chosen for the course (may no longer be an active admin); null = nobody chosen. */
  chosenId: number | null;
  /** A reviewer was chosen but is no longer an active admin, so the first admin reviews. */
  fallback: boolean;
}

/**
 * The one place that decides who reviews a course's grades: the chosen user while they are an active admin, else the
 * first admin (the active admin with the earliest `adminSince`, ties by user id). Null only when the course does not
 * exist or no admin is active.
 */
export function effectiveReviewer(db: Reader, courseId: number): EffectiveReviewer | null {
  const course = db.select({ chosen: courses.reviewerUserId, chosenAt: courses.reviewerChosenAt }).from(courses).where(eq(courses.id, courseId)).get();
  if (!course) return null;
  const admins = activeAdmins(db);
  // The chosen user counts only if they have been an admin ever since they were chosen: an admin who stepped down and
  // was promoted again (a new `adminSince`) was not chosen again. A choice with no recorded time predates the column.
  const since = course.chosen === null ? null : db.select({ at: sql<number>`coalesce(${users.adminSince}, ${users.createdAt})` }).from(users).where(eq(users.id, course.chosen)).get()?.at ?? null;
  const stillChosen = course.chosenAt === null || (since !== null && since <= course.chosenAt.getTime());
  const chosen = course.chosen === null || !stillChosen ? undefined : admins.find((a) => a.id === course.chosen);
  const picked = chosen ?? admins[0];
  if (!picked) return null;
  const row = db.select({ email: users.email }).from(users).where(eq(users.id, picked.id)).get();
  return { id: picked.id, fullName: picked.fullName, email: row?.email ?? "", chosenId: course.chosen, fallback: course.chosen !== null && !chosen };
}

/** The actor must be the course's effective reviewer, and the course must be writable. Re-reads everything. */
export function assertReviewer(db: Reader, actor: Actor, courseId: number): User {
  const user = assertAdmin(db, actor);
  const course = assertCourseWritable(db, courseId);
  const reviewer = effectiveReviewer(db, course.id);
  if (!reviewer || reviewer.id !== user.id) {
    throw new AccessDeniedError(reviewer ? `Only ${reviewer.fullName} reviews the grades of this course` : "This course has no reviewing admin");
  }
  return user;
}

/** Only the first admin chooses (or resets, with null) the reviewing admin of a course; the choice is audited and mailed. */
export function setReviewer(db: Db, actor: Actor, courseId: number, userId: number | null, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      const user = assertAdmin(tx, actor);
      if (seniorAdminId(tx) !== user.id) throw new AccessDeniedError("Only the first admin can change the reviewing admin");
      const course = assertCourseWritable(tx, courseId);
      if (userId !== null && !activeAdmins(tx).some((a) => a.id === userId)) {
        throw new DomainError("not_an_admin", "The reviewing admin must be an active admin");
      }
      const before = effectiveReviewer(tx, courseId);
      tx.update(courses).set({ reviewerUserId: userId, reviewerChosenAt: userId === null ? null : now }).where(eq(courses.id, courseId)).run();
      const after = effectiveReviewer(tx, courseId);
      audit(
        tx,
        { actorId: user.id, action: "review.reviewer_set", target: `course:${courseId}`, meta: { chosen: userId, from: before?.id ?? null, to: after?.id ?? null } },
        now,
      );
      if (after && after.id !== before?.id && after.email) {
        enqueueMail(tx, after.email, "reviewer_assigned", { courseName: course.name, assignedByName: user.fullName, link: `${baseUrl()}/admin/review` }, { createdBy: user.id }, now);
      }
    },
    { behavior: "immediate" },
  );
}

export interface ReviewerFallback {
  courseId: number;
  courseName: string;
  /** The admin who was chosen and is no longer an active admin. */
  chosenName: string;
  /** Who reviews instead. */
  reviewerName: string;
}

/** Active courses whose chosen reviewer stopped being an active admin — the banner shown to every admin. */
export function reviewerFallbacks(db: Reader): ReviewerFallback[] {
  const rows = db
    .select({ id: courses.id, name: courses.name, chosen: courses.reviewerUserId })
    .from(courses)
    .where(and(eq(courses.status, "active"), isNotNull(courses.reviewerUserId)))
    .orderBy(asc(courses.id))
    .all();
  const out: ReviewerFallback[] = [];
  for (const c of rows) {
    const reviewer = effectiveReviewer(db, c.id);
    if (!reviewer?.fallback) continue;
    const chosen = db.select({ name: users.fullName }).from(users).where(eq(users.id, c.chosen!)).get();
    out.push({ courseId: c.id, courseName: c.name, chosenName: chosen?.name ?? "A former admin", reviewerName: reviewer.fullName });
  }
  return out;
}
