import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courses } from "@/lib/db/schema";
import { addOrUpdateCourseFromMoodle, archiveCourse, unarchiveCourse } from "@/lib/moodle/courses";
import { createFakeMoodle, type FakeCourse, GOOD_TOKEN, loadCourseFixture } from "@/lib/moodle/testing/fake-moodle";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";

let db: Db;
let admin: Actor;
let fixture: FakeCourse;
const NOW = new Date("2026-09-30T12:00:00Z");

beforeEach(() => {
  testEnv();
  db = memoryDb();
  admin = { id: insertUser(db, "admin").id, role: "admin" };
  fixture = loadCourseFixture("course-37892-2026-autumn");
});

const row = (id: number) => db.select().from(courses).where(eq(courses.id, id)).get()!;

describe("course dates kept for retention (S13)", () => {
  it("stores Moodle's course end date on add and refresh; 0 means none", async () => {
    Object.assign(fixture.course, { enddate: 1_798_675_200 }); // 2026-12-31T00:00:00Z
    const fake = createFakeMoodle([fixture]);
    const { course } = await addOrUpdateCourseFromMoodle({ db, moodle: fake.client, now: () => NOW }, admin, 37892, GOOD_TOKEN);
    expect(row(course.id).endsAt?.toISOString()).toBe("2026-12-31T00:00:00.000Z");

    Object.assign(fixture.course, { enddate: 0 });
    await addOrUpdateCourseFromMoodle({ db, moodle: createFakeMoodle([fixture]).client, now: () => NOW }, admin, 37892, GOOD_TOKEN);
    expect(row(course.id).endsAt).toBeNull();
  });

  it("archiving records when; unarchiving clears it; re-archiving restarts the clock", async () => {
    const fake = createFakeMoodle([fixture]);
    const { course } = await addOrUpdateCourseFromMoodle({ db, moodle: fake.client, now: () => NOW }, admin, 37892, GOOD_TOKEN);
    expect(row(course.id).archivedAt).toBeNull();
    archiveCourse(db, admin, course.id, new Date("2026-10-01T00:00:00Z"));
    expect(row(course.id).archivedAt?.toISOString()).toBe("2026-10-01T00:00:00.000Z");
    archiveCourse(db, admin, course.id, new Date("2026-11-01T00:00:00Z")); // already archived: no change
    expect(row(course.id).archivedAt?.toISOString()).toBe("2026-10-01T00:00:00.000Z");
    unarchiveCourse(db, admin, course.id, new Date("2026-10-05T00:00:00Z"));
    expect(row(course.id).archivedAt).toBeNull();
    archiveCourse(db, admin, course.id, new Date("2026-10-07T00:00:00Z"));
    expect(row(course.id).archivedAt?.toISOString()).toBe("2026-10-07T00:00:00.000Z");
  });
});
