import type { Db } from "@/lib/db/db";
import type { EnrolledUser } from "@/lib/moodle/schemas";
import type { CourseSnapshot } from "@/lib/moodle/snapshot";
import { applySnapshot } from "@/lib/moodle/sync";

/** A SYNTHETIC participant for meeting tests: roles by shortname, groups as `[id, name]`. */
export function participant(
  id: number,
  name: string,
  opts: { roles?: string[]; groups?: [number, string][] | null; email?: string } = {},
): EnrolledUser {
  const [firstname, ...rest] = name.split(" ");
  return {
    id,
    username: `u${id}`,
    firstname,
    lastname: rest.join(" "),
    fullname: name,
    email: opts.email ?? `u${id}@example.test`,
    idnumber: undefined,
    roles: (opts.roles ?? ["student"]).map((shortname) => ({ shortname })),
    groups: opts.groups === null ? undefined : (opts.groups ?? []).map(([gid, gname]) => ({ id: gid, name: gname })),
  };
}

/** Apply a roster-only snapshot (no assignments) through the real sync. */
export function syncRoster(db: Db, course: { id: number; moodleCourseId: number }, users: EnrolledUser[], at: Date): void {
  const snap: CourseSnapshot = {
    moodleCourseId: course.moodleCourseId,
    fetchedAt: at,
    courseName: null,
    users,
    assignments: [],
    submissions: new Map(),
    extensions: new Map(),
  };
  db.transaction((tx) => applySnapshot(tx, course, snap));
}
