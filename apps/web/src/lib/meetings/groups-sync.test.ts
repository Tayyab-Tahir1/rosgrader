import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeCourse, makeUser } from "@/lib/allocation/testing/synthetic";
import type { Db } from "@/lib/db/db";
import { auditLog, type Course, courseStudents, graderEmailLinks, moodleGroupMembers, moodleGroups, students, type User, users } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { myStudents } from "./access";
import { isStudentOnly, normaliseName } from "./groups-sync";
import { participant as p, syncRoster } from "./testing";

let db: Db;
let course: Course;
let alpha: User;
let beta: User;
let clock = Date.parse("2026-10-01T08:00:00Z");
const tick = () => new Date((clock += 60_000));

const groupsOf = () => db.select().from(moodleGroups).where(eq(moodleGroups.courseId, course.id)).all().sort((a, b) => a.moodleGroupId - b.moodleGroupId);
const names = (list: { fullName: string }[]) => list.map((s) => s.fullName);

beforeEach(() => {
  testEnv();
  db = memoryDb();
  course = makeCourse(db, 777001);
  alpha = makeUser(db, "grader", "Grader Älpha", "grader.alpha@example.test");
  beta = makeUser(db, "grader", "Grader Beta", "grader.beta@example.test");
});

describe("names and roles", () => {
  it("compares names without case, accents or extra spaces", () => {
    expect(normaliseName("  Grader   ÄLPHA ")).toBe("grader alpha");
    expect(normaliseName("Tõnis Mägi")).toBe(normaliseName("tonis magi"));
  });

  it("counts only people whose sole role is student", () => {
    expect(isStudentOnly(["student"])).toBe(true);
    expect(isStudentOnly(["student", "teacher"])).toBe(false);
    expect(isStudentOnly(["editingteacher"])).toBe(false);
    expect(isStudentOnly([])).toBe(true);
    expect(isStudentOnly(null)).toBe(true);
  });
});

describe("syncGroups through the course sync", () => {
  it("stores groups, members and roles, and matches each group's TA by name", () => {
    syncRoster(
      db,
      course,
      [
        p(1, "Student One", { groups: [[10, "Grader Alpha"]] }),
        p(2, "Student Two", { groups: [[11, "Grader Beta"]] }),
        p(3, "Both Roles", { roles: ["student", "teacher"], groups: [[10, "Grader Alpha"]] }),
        p(4, "Teacher Only", { roles: ["editingteacher"], groups: [[10, "Grader Alpha"]] }),
      ],
      tick(),
    );
    const [g10, g11] = groupsOf();
    expect(g10).toMatchObject({ name: "Grader Alpha", graderId: alpha.id, mappedBy: "name" });
    expect(g11).toMatchObject({ name: "Grader Beta", graderId: beta.id, mappedBy: "name" });
    expect(db.select().from(moodleGroupMembers).where(eq(moodleGroupMembers.groupId, g10.id)).all().map((m) => [m.fullName, m.kind]).sort()).toEqual([
      ["Both Roles", "teacher"],
      ["Student One", "student"],
      ["Teacher Only", "teacher"],
    ]);
    // the grading roster is unchanged: a both-role user stays, a teacher-only one is not a student
    expect(db.select().from(students).all().map((s) => s.fullName).sort()).toEqual(["Both Roles", "Student One", "Student Two"]);
    const both = db.select().from(students).where(eq(students.moodleUserId, 3)).get()!;
    expect(db.select().from(courseStudents).where(and(eq(courseStudents.studentId, both.id), eq(courseStudents.courseId, course.id))).get()?.moodleRoles).toEqual(["student", "teacher"]);
    // the meeting list has only the student-only member
    expect(names(myStudents(db, course.id, alpha.id))).toEqual(["Student One"]);
    expect(names(myStudents(db, course.id, beta.id))).toEqual(["Student Two"]);
  });

  it("prefers a single teacher member who is an app user (by Moodle id, then email link)", () => {
    const gamma = makeUser(db, "grader", "Gamma Person", "gamma@example.test");
    db.insert(graderEmailLinks).values({ email: "gamma.alias@taltech.example.test", userId: gamma.id, createdBy: gamma.id, createdAt: tick() }).run();
    syncRoster(
      db,
      course,
      [
        p(1, "Student One", { groups: [[20, "Lab A"]] }),
        p(90, "Gamma Moodle", { roles: ["teacher"], email: "Gamma.Alias@taltech.example.test", groups: [[20, "Lab A"]] }),
      ],
      tick(),
    );
    expect(groupsOf()[0]).toMatchObject({ graderId: gamma.id, mappedBy: "member" });
  });

  it("leaves a group unmatched when two users fit, and keeps an admin's choice on later syncs", () => {
    makeUser(db, "grader", "Grader Beta", "beta.twin@example.test");
    const people = [p(1, "Student One", { groups: [[11, "Grader Beta"]] })];
    syncRoster(db, course, people, tick());
    expect(groupsOf()[0]).toMatchObject({ graderId: null, mappedBy: null });
    db.update(moodleGroups).set({ graderId: alpha.id, mappedBy: "admin" }).run();
    syncRoster(db, course, people, tick());
    expect(groupsOf()[0]).toMatchObject({ graderId: alpha.id, mappedBy: "admin" });
  });

  it("replaces memberships: a student who moves group moves list", () => {
    syncRoster(db, course, [p(1, "Student One", { groups: [[10, "Grader Alpha"]] }), p(2, "Student Two", { groups: [[11, "Grader Beta"]] })], tick());
    syncRoster(db, course, [p(1, "Student One", { groups: [[11, "Grader Beta"]] }), p(2, "Student Two", { groups: [[11, "Grader Beta"]] })], tick());
    expect(names(myStudents(db, course.id, alpha.id))).toEqual([]);
    expect(names(myStudents(db, course.id, beta.id))).toEqual(["Student One", "Student Two"]);
    expect(groupsOf()[0].removedAt).not.toBeNull();
  });

  it("changes nothing when the participants carry no groups (the token can't see them)", () => {
    syncRoster(db, course, [p(1, "Student One", { groups: [[10, "Grader Alpha"]] })], tick());
    syncRoster(db, course, [p(1, "Student One", { groups: null })], tick());
    expect(groupsOf()[0].removedAt).toBeNull();
    expect(names(myStudents(db, course.id, alpha.id))).toEqual(["Student One"]);
  });

  it("keeps the groups when a sync sees nobody in any group (a narrower Moodle view), and audits automatic matches", () => {
    syncRoster(db, course, [p(1, "Student One", { groups: [[10, "Grader Alpha"]] })], tick());
    syncRoster(db, course, [p(1, "Student One", { groups: [] })], tick());
    expect(groupsOf()[0].removedAt).toBeNull();
    expect(names(myStudents(db, course.id, alpha.id))).toEqual(["Student One"]);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "meeting.group_auto_map")).all().map((a) => a.meta)).toEqual([
      { group: "Grader Alpha", before: null, after: alpha.id, by: "name" },
    ]);
  });

  it("matches by the group's name before a teacher member: a lecturer in every group doesn't take them all", () => {
    const lecturer = makeUser(db, "admin", "Lecturer Person", "lecturer@example.test", undefined);
    db.update(users).set({ moodleUserId: 99 }).where(eq(users.id, lecturer.id)).run();
    const lect = (): [number, string][] => [[10, "Grader Alpha"], [11, "Grader Beta"], [12, "Lab C"]];
    syncRoster(
      db,
      course,
      [p(1, "Student One", { groups: [[10, "Grader Alpha"]] }), p(2, "Student Two", { groups: [[11, "Grader Beta"]] }), p(99, "Lecturer Person", { roles: ["editingteacher"], groups: lect() })],
      tick(),
    );
    expect(groupsOf().map((g) => [g.name, g.graderId, g.mappedBy])).toEqual([
      ["Grader Alpha", alpha.id, "name"],
      ["Grader Beta", beta.id, "name"],
      ["Lab C", lecturer.id, "member"],
    ]);
  });

  it("drops a student off the list once they also get a teacher role", () => {
    syncRoster(db, course, [p(1, "Student One", { groups: [[10, "Grader Alpha"]] })], tick());
    syncRoster(db, course, [p(1, "Student One", { roles: ["student", "teacher"], groups: [[10, "Grader Alpha"]] })], tick());
    expect(names(myStudents(db, course.id, alpha.id))).toEqual([]);
  });
});
