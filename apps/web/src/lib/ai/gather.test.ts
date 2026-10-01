import { describe, expect, it } from "vitest";
import { makeCourse, makeStudents, makeUser } from "@/lib/allocation/testing/synthetic";
import { memoryDb, testEnv } from "@/test/helpers";
import { redactionContext } from "./gather";
import { redactText } from "./redact";

describe("fix round 1, item 3: the redaction context covers the whole course", () => {
  it("lists every other student of the course (code, name, email) and both people involved", () => {
    testEnv();
    const db = memoryDb();
    const grader = makeUser(db, "grader", "Grader Alpha", "grader.alpha@example.test");
    const course = makeCourse(db, 1);
    const other = makeCourse(db, 2);
    const studs = makeStudents(db, course.id, 4, 100);
    const elsewhere = makeStudents(db, other.id, 1, 900)[0];
    const ctx = redactionContext(db, studs[0], grader.id, course.id);
    expect(ctx.student).toMatchObject({ fullName: "Student 01", code: studs[0].code });
    expect(ctx.grader).toMatchObject({ fullName: "Grader Alpha" });
    expect(ctx.others?.map((o) => o.code).sort()).toEqual([studs[1].code, studs[2].code, studs[3].code].sort());
    expect(ctx.others?.some((o) => o.code === studs[0].code)).toBe(false);
    expect(ctx.others?.some((o) => o.code === elsewhere.code)).toBe(false);

    // a teammate's code and name in the submission are redacted, and so is the student's own email handle
    const text = `# copied from ${studs[2].fullName} (${studs[2].code}); owner ${studs[0].email!.split("@")[0]}`;
    const out = redactText(text, ctx);
    expect(out).not.toContain(studs[2].code!);
    expect(out).not.toContain("Student 03");
    expect(out).not.toContain(studs[0].email!.split("@")[0]);
  });
});
