import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courses } from "@/lib/db/schema";
import { assertReviewer } from "@/lib/review/reviewer";

/**
 * S46, Review → Publish: "Only students who attended a TA meeting". It changes what goes to Moodle, so only the
 * course's reviewing admin switches it (an active course; audited). Publishing reads it on every run.
 */
export function setPublishRequiresMeeting(db: Db, actor: Actor, courseId: number, on: boolean, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      const user = assertReviewer(tx, actor, courseId);
      const course = tx.select({ on: courses.publishRequiresMeeting }).from(courses).where(eq(courses.id, courseId)).get();
      if (!course || course.on === on) return;
      tx.update(courses).set({ publishRequiresMeeting: on }).where(eq(courses.id, courseId)).run();
      audit(tx, { actorId: user.id, action: "course.publish_requires_meeting", target: `course:${courseId}`, meta: { on } }, now);
    },
    { behavior: "immediate" },
  );
}

/** S46: the lowest TA rating (whole number 0–10) a student needs while the switch is on; null clears it. Reviewer only; audited. */
export function setPublishMinMeetingScore(db: Db, actor: Actor, courseId: number, min: number | null, now: Date = new Date()): void {
  if (min !== null && (!Number.isInteger(min) || min < 0 || min > 10)) throw new DomainError("invalid_min_score", "The minimum TA rating is a whole number from 0 to 10.");
  db.transaction(
    (tx) => {
      const user = assertReviewer(tx, actor, courseId);
      const course = tx.select({ min: courses.publishMinMeetingScore }).from(courses).where(eq(courses.id, courseId)).get();
      if (!course || course.min === min) return;
      tx.update(courses).set({ publishMinMeetingScore: min }).where(eq(courses.id, courseId)).run();
      audit(tx, { actorId: user.id, action: "course.publish_min_meeting_score", target: `course:${courseId}`, meta: { min } }, now);
    },
    { behavior: "immediate" },
  );
}
