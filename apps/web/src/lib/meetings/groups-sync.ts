import { and, eq, inArray, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import {
  type GroupMappedBy,
  type GroupMemberKind,
  graderEmailLinks,
  moodleGroupMembers,
  moodleGroups,
  users,
} from "@/lib/db/schema";
import type { EnrolledUser } from "@/lib/moodle/schemas";

type Writer = Pick<Db, "select" | "insert" | "update" | "delete">;

export interface GroupSyncResult {
  /** False when no participant carried a `groups` list: the token can't see groups and nothing was changed. */
  seen: boolean;
  groups: number;
}

/** Role shortnames of a participant, blanks dropped. */
export function rolesOf(u: Pick<EnrolledUser, "roles">): string[] {
  return (u.roles ?? []).map((r) => r.shortname ?? "").filter(Boolean);
}

/** Meetings list only people whose only role is student; no visible roles counts as student (as the roster does). */
export function isStudentOnly(roles: readonly string[] | null | undefined): boolean {
  return !roles || roles.every((r) => r === "student");
}

/** "Tõnis  Mägi " → "tonis magi": the TA's name as a group name is compared without case, accents or extra spaces. */
export function normaliseName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Store the course's Moodle groups and who is in them (S45), from the participants list the sync already reads.
 * Memberships are replaced on each sync that sees groups; a group that disappeared is marked removed. Groups without
 * an admin's choice get their TA matched again: the single active user whose name is the group's name, else a single
 * teacher member who is an app user.
 */
export function syncGroups(
  tx: Writer,
  courseId: number,
  people: readonly EnrolledUser[],
  studentIdByMoodle: ReadonlyMap<number, number>,
  now: Date,
): GroupSyncResult {
  if (!people.some((u) => Array.isArray(u.groups))) return { seen: false, groups: 0 };

  const names = new Map<number, string>();
  for (const u of people) for (const g of u.groups ?? []) names.set(g.id, g.name.trim() || `Group ${g.id}`);

  const existing = tx.select().from(moodleGroups).where(eq(moodleGroups.courseId, courseId)).all();
  // nobody in any group while the course has groups: a narrower view (separate groups), not a course without groups
  if (names.size === 0 && existing.some((g) => !g.removedAt)) return { seen: false, groups: 0 };
  const byMoodleId = new Map(existing.map((g) => [g.moodleGroupId, g]));
  const localId = new Map<number, number>();
  for (const [moodleGroupId, name] of names) {
    const row = byMoodleId.get(moodleGroupId);
    if (!row) {
      const id = tx
        .insert(moodleGroups)
        .values({ courseId, moodleGroupId, name, updatedAt: now })
        .returning({ id: moodleGroups.id })
        .get().id;
      localId.set(moodleGroupId, id);
      continue;
    }
    localId.set(moodleGroupId, row.id);
    if (row.name !== name || row.removedAt) {
      tx.update(moodleGroups).set({ name, removedAt: null, updatedAt: now }).where(eq(moodleGroups.id, row.id)).run();
    }
  }
  for (const row of existing) {
    if (!names.has(row.moodleGroupId) && !row.removedAt) {
      tx.update(moodleGroups).set({ removedAt: now, updatedAt: now }).where(eq(moodleGroups.id, row.id)).run();
    }
  }

  const allIds = [...new Set([...existing.map((g) => g.id), ...localId.values()])];
  if (allIds.length > 0) tx.delete(moodleGroupMembers).where(inArray(moodleGroupMembers.groupId, allIds)).run();
  for (const u of people) {
    const kind: GroupMemberKind = isStudentOnly(rolesOf(u)) ? "student" : "teacher";
    const fullName = u.fullname.trim() || `${u.firstname} ${u.lastname}`.trim();
    for (const g of u.groups ?? []) {
      tx.insert(moodleGroupMembers)
        .values({
          groupId: localId.get(g.id)!,
          moodleUserId: u.id,
          kind,
          studentId: studentIdByMoodle.get(u.id) ?? null,
          email: u.email?.trim().toLowerCase() || null,
          fullName,
        })
        .onConflictDoNothing()
        .run();
    }
  }

  matchGroupGraders(tx, courseId, now);
  return { seen: true, groups: names.size };
}

/** Re-match every live group of the course that an admin hasn't set. */
export function matchGroupGraders(tx: Writer, courseId: number, now: Date): void {
  const staff = tx
    .select({ id: users.id, moodleUserId: users.moodleUserId, email: users.email, fullName: users.fullName })
    .from(users)
    .where(eq(users.active, true))
    .all();
  const byMoodle = new Map(staff.filter((u) => u.moodleUserId !== null).map((u) => [u.moodleUserId as number, u.id]));
  const byEmail = new Map(staff.map((u) => [u.email.trim().toLowerCase(), u.id]));
  const active = new Set(staff.map((u) => u.id));
  for (const link of tx.select().from(graderEmailLinks).all()) {
    if (link.userId !== null && active.has(link.userId) && !byEmail.has(link.email)) byEmail.set(link.email, link.userId);
  }
  const byName = new Map<string, number[]>();
  for (const u of staff) {
    const key = normaliseName(u.fullName);
    byName.set(key, [...(byName.get(key) ?? []), u.id]);
  }

  const groups = tx
    .select()
    .from(moodleGroups)
    .where(and(eq(moodleGroups.courseId, courseId), isNull(moodleGroups.removedAt)))
    .all();
  for (const group of groups) {
    if (group.mappedBy === "admin") continue;
    const teachers = tx
      .select()
      .from(moodleGroupMembers)
      .where(and(eq(moodleGroupMembers.groupId, group.id), eq(moodleGroupMembers.kind, "teacher")))
      .all();
    const viaMember = new Set<number>();
    for (const t of teachers) {
      const id = byMoodle.get(t.moodleUserId) ?? (t.email ? byEmail.get(t.email) : undefined);
      if (id !== undefined) viaMember.add(id);
    }
    const viaName = byName.get(normaliseName(group.name)) ?? [];
    let next: { graderId: number | null; mappedBy: GroupMappedBy | null } = { graderId: null, mappedBy: null };
    // the group's name first (IAS0220 names each group after its TA): a lecturer in every group must not take them all
    if (viaName.length === 1) next = { graderId: viaName[0], mappedBy: "name" };
    else if (viaMember.size === 1) next = { graderId: [...viaMember][0], mappedBy: "member" };
    if (next.graderId !== group.graderId || next.mappedBy !== group.mappedBy) {
      tx.update(moodleGroups).set({ ...next, updatedAt: now }).where(eq(moodleGroups.id, group.id)).run();
      // who sees a group's students changed without an admin: keep a trace
      if (next.graderId !== group.graderId) {
        audit(
          tx,
          { actorId: null, action: "meeting.group_auto_map", target: `group:${group.id}`, meta: { group: group.name, before: group.graderId, after: next.graderId, by: next.mappedBy } },
          now,
        );
      }
    }
  }
}
