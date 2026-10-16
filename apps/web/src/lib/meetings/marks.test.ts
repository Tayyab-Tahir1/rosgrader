import { beforeEach, describe, expect, it } from "vitest";
import { makeCourse, makeStudents, makeTask, makeUser, TEST_EPOCH } from "@/lib/allocation/testing/synthetic";
import { type Db } from "@/lib/db/db";
import { meetings } from "@/lib/db/schema";
import { scoreKey } from "@/lib/grades/repo";
import { memoryDb, testEnv } from "@/test/helpers";
import { markOf, meetingSummary } from "./mark-view";
import { meetingMarks } from "./marks";

let db: Db;
let courseId: number;
let t1: number;
let t2: number;
let s: number[];
let anna: number;
let bert: number;

function meet(studentId: number, taskId: number | null, meetingDate: string, attended: boolean, score: number | null, graderId = anna, course = courseId) {
  db.insert(meetings).values({ courseId: course, studentId, graderId, taskId, meetingDate, attended, score, createdAt: TEST_EPOCH, updatedAt: TEST_EPOCH, updatedBy: graderId }).run();
}

beforeEach(() => {
  testEnv();
  db = memoryDb();
  const course = makeCourse(db, 777046);
  courseId = course.id;
  t1 = makeTask(db, courseId, "Task 4.1", 1, null).id;
  t2 = makeTask(db, courseId, "Task 4.2", 2, null).id;
  s = makeStudents(db, courseId, 4, 46000).map((x) => x.id);
  anna = makeUser(db, "grader", "Anna Tamm", "anna@example.test").id;
  bert = makeUser(db, "grader", "Bert Kask", "bert@example.test").id;
});

describe("meetingMarks", () => {
  it("counts only meetings logged for the task, and the latest attended one wins", () => {
    meet(s[0], t1, "2026-10-05", true, 6, bert);
    meet(s[0], t1, "2026-10-12", false, null);
    meet(s[0], t1, "2026-10-08", true, 8);
    meet(s[0], null, "2026-10-14", true, 10);
    const marks = meetingMarks(db, courseId);
    expect(marks.get(scoreKey(t1, s[0]))).toEqual({ attended: true, score: 8, taName: "Anna Tamm", date: "2026-10-08", count: 3 });
    // a General / other meeting never counts for a task
    expect(marks.get(scoreKey(t2, s[0]))).toBeUndefined();
  });

  it("marks a student absent when no meeting for the task was attended, with the latest absence", () => {
    meet(s[1], t2, "2026-10-06", false, null, bert);
    meet(s[1], t2, "2026-10-13", false, null);
    expect(meetingMarks(db, courseId).get(scoreKey(t2, s[1]))).toEqual({ attended: false, score: null, taName: "Anna Tamm", date: "2026-10-13", count: 2 });
  });

  it("limits to the given tasks and course", () => {
    const other = makeCourse(db, 777047).id;
    meet(s[2], t1, "2026-10-05", true, 7);
    meet(s[2], t2, "2026-10-12", true, 9);
    meet(s[3], t1, "2026-10-05", true, 5, anna, other);
    const marks = meetingMarks(db, courseId, [t2]);
    expect([...marks.keys()]).toEqual([scoreKey(t2, s[2])]);
    expect(meetingMarks(db, courseId, []).size).toBe(0);
  });
});

describe("markOf / meetingSummary", () => {
  it("drops a rating kept on an absence and describes each state", () => {
    expect(markOf([])).toBeNull();
    expect(markOf([{ attended: false, score: 4, taName: "Anna", date: "2026-10-12" }])?.score).toBeNull();
    expect(meetingSummary(null)).toBe("No TA meeting logged for this task");
    expect(meetingSummary({ attended: true, score: null, taName: "Anna", date: "2026-10-12", count: 1 })).toBe("Attended the TA meeting on Mon 12 Oct with Anna · not rated");
    expect(meetingSummary({ attended: true, score: 7, taName: "Anna", date: "2026-10-12", count: 2 })).toBe("Attended the TA meeting on Mon 12 Oct with Anna · rating 7/10 (2 logged)");
    expect(meetingSummary({ attended: false, score: null, taName: "Anna", date: "2026-10-12", count: 1 })).toBe("Absent from the TA meeting on Mon 12 Oct with Anna");
  });
});
