import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courseStudents, courses, pendingGraders, students, tasks } from "@/lib/db/schema";
import { insertUser } from "@/test/helpers";

/**
 * TEST ONLY — a SYNTHETIC course matching testing/fixture.ts. Grader Alpha matches by email, Grader Bravo by the
 * grader code on a row without an email ("900002", the sheet writes "900002IAPM"), "Outside Helper" is a pending
 * grader from the workbook. Student 100004's code comes only from a package name (untrusted).
 */
export function responsesWorld(db: Db) {
  const now = new Date("2026-09-01T08:00:00Z");
  const admin: Actor = { id: insertUser(db, "admin").id, role: "admin" };
  const alpha = insertUser(db, "grader", { email: "grader.alpha@example.test", fullName: "Grader Alpha", graderCode: "900001" });
  const bravo = insertUser(db, "grader", { email: "bravo.personal@example.test", fullName: "Grader Bravo", graderCode: "900002" });
  const charlie = insertUser(db, "grader", { email: "grader.charlie@example.test", fullName: "Grader Charlie", graderCode: "900003" });
  const courseId = db.insert(courses).values({ moodleCourseId: 4242, name: "IAS0220 (synthetic)", createdAt: now }).returning().get().id;
  const task = (slug: string, title: string, sortOrder: number) =>
    db.insert(tasks).values({ courseId, slug, title, sortOrder, createdAt: now }).returning().get();
  const t1 = task("task-1", "Task 1", 1);
  const t2 = task("task-2", "Task 2", 2);
  const t3 = task("task-3-1", "Task 3.1", 3);
  const student = (code: string, name: string, codeSource: "moodle" | "package" = "moodle") => {
    const s = db.insert(students).values({ fullName: name, code, codeSource, createdAt: now }).returning().get();
    db.insert(courseStudents).values({ courseId, studentId: s.id, enrolledAt: now }).run();
    return s;
  };
  const s1 = student("100001", "Synthetic Student 01");
  const s2 = student("100002", "Synthetic Student 02");
  const s3 = student("100003", "Synthetic Student 03");
  const s4 = student("100004", "Synthetic Student 04", "package");
  const helper = db.insert(pendingGraders).values({ courseId, excelName: "Outside Helper", nameKey: "outside helper", createdAt: now }).returning().get();
  return { admin, alpha, bravo, charlie, courseId, t1, t2, t3, s1, s2, s3, s4, helper, now };
}
