import { and, asc, eq, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { type GroupMappedBy, moodleGroupMembers, moodleGroups, users } from "@/lib/db/schema";
import { assertCourseWritable } from "@/lib/moodle/course-guard";
import { matchGroupGraders } from "./groups-sync";

export interface GroupView {
  id: number;
  name: string;
  graderId: number | null;
  graderName: string | null;
  mappedBy: GroupMappedBy | null;
  students: number;
  teachers: string[];
}

/** The course's live Moodle groups with their TA, for the admin's mapping table. */
export function listGroups(db: Db, actor: Actor, courseId: number): GroupView[] {
  assertAdmin(db, actor);
  const groups = db
    .select({ g: moodleGroups, graderName: users.fullName })
    .from(moodleGroups)
    .leftJoin(users, eq(users.id, moodleGroups.graderId))
    .where(and(eq(moodleGroups.courseId, courseId), isNull(moodleGroups.removedAt)))
    .orderBy(asc(moodleGroups.name))
    .all();
  return groups.map(({ g, graderName }) => {
    const members = db.select().from(moodleGroupMembers).where(eq(moodleGroupMembers.groupId, g.id)).all();
    return {
      id: g.id,
      name: g.name,
      graderId: g.graderId,
      graderName,
      mappedBy: g.mappedBy,
      students: members.filter((m) => m.kind === "student").length,
      teachers: members.filter((m) => m.kind === "teacher").map((m) => m.fullName).sort(),
    };
  });
}

/**
 * An admin sets a group's TA (null: nobody). `"auto"` hands the group back to automatic matching. An admin's choice
 * is kept by later syncs.
 */
export function setGroupGrader(db: Db, actor: Actor, courseId: number, groupId: number, graderId: number | null | "auto", now: Date = new Date()): void {
  db.transaction((tx) => {
    assertAdmin(tx, actor);
    assertCourseWritable(tx, courseId);
    const group = tx
      .select()
      .from(moodleGroups)
      .where(and(eq(moodleGroups.id, groupId), eq(moodleGroups.courseId, courseId), isNull(moodleGroups.removedAt)))
      .get();
    if (!group) throw new DomainError("group_not_found", "Group not found");
    if (typeof graderId === "number") {
      const user = tx.select().from(users).where(eq(users.id, graderId)).get();
      if (!user || !user.active) throw new DomainError("invalid_grader", "Choose an active user");
    }
    if (graderId === "auto") {
      tx.update(moodleGroups).set({ graderId: null, mappedBy: null, updatedAt: now }).where(eq(moodleGroups.id, groupId)).run();
      matchGroupGraders(tx, courseId, now);
    } else {
      tx.update(moodleGroups).set({ graderId, mappedBy: "admin", updatedAt: now }).where(eq(moodleGroups.id, groupId)).run();
    }
    const after = tx.select().from(moodleGroups).where(eq(moodleGroups.id, groupId)).get()!;
    audit(
      tx,
      {
        actorId: actor.id,
        action: "meeting.group_map",
        target: `group:${groupId}`,
        meta: { group: group.name, before: group.graderId, after: after.graderId, mappedBy: after.mappedBy },
      },
      now,
    );
  });
}
