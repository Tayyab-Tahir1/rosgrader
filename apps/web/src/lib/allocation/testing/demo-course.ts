import type { Db } from "@/lib/db/db";
import type { Student, Task, User } from "@/lib/db/schema";
import {
  makeAllocation,
  makeAnalysis,
  makeCourse,
  makeDraft,
  makeGrade,
  makeStudents,
  makeSubmission,
  makeTask,
  makeUser,
} from "./synthetic";

export const DEMO_GRADERS = [
  { name: "Grader Alpha", email: "grader.alpha@example.test" },
  { name: "Grader Bravo", email: "grader.bravo@example.test" },
  { name: "Grader Charlie", email: "grader.charlie@example.test" },
  { name: "Grader Delta", email: "grader.delta@example.test" },
] as const;

export interface DemoCourse {
  courseId: number;
  admin: User;
  graders: User[];
  students: Student[];
  tasks: { t1: Task; t2: Task; t31: Task; t32: Task };
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * A SYNTHETIC course for e2e tests and screenshots: 24 students, 4 graders + the bootstrap admin, Task 1 fully
 * graded, Task 2 distributed and partly graded (with rotation repeats, analysed students and a similarity
 * pair), Task 3.1 submitted but not distributed (incl. a draft, a pending extension and a late one).
 * `base` keeps Moodle ids / codes unique when several demo courses live in one database.
 */
export function seedDemoCourse(db: Db, opts: { moodleCourseId: number; base: number; now?: Date; name?: string; term?: string }): DemoCourse {
  const now = opts.now ?? new Date();
  const admin = makeUser(db, "admin", "Admin Bootstrap", "admin.bootstrap@example.test", now);
  const graders = DEMO_GRADERS.map((g) => makeUser(db, "grader", g.name, g.email, now));
  const course = makeCourse(db, opts.moodleCourseId, opts.name ?? "IAS0220_EN_2026_sügis", opts.term ?? "2026 Autumn", now);
  const due = (days: number) => new Date(now.getTime() + days * DAY);
  const t1 = makeTask(db, course.id, "Task 1", 1, due(-20), now);
  const t2 = makeTask(db, course.id, "Task 2", 2, due(-6), now);
  const t31 = makeTask(db, course.id, "Task 3.1", 3, due(-1), now);
  const t32 = makeTask(db, course.id, "Task 3.2", 4, due(6), now);
  const students = makeStudents(db, course.id, 24, opts.base, now);
  const team = [admin, ...graders];

  // Task 1: everyone submitted, graded round-robin.
  students.forEach((s, i) => {
    makeSubmission(db, t1.id, s.id, { at: i === 2 ? new Date(due(-20).getTime() + 26 * HOUR) : due(-21), late: i === 2, version: `t1-${s.id}` });
    const g = team[i % team.length];
    makeAllocation(db, t1.id, s.id, g.id, due(-19), admin.id);
    makeGrade(db, t1.id, s.id, g.id, 6 + ((i * 7) % 9) / 2, {
      at: due(-15 + (i % 4)),
      commentStudent: i % 3 === 0 ? "Clean package, nodes named correctly.\nMinor: remove the build folder." : "Good work.",
    });
  });

  // Task 2: 22 submitted, distributed so that some students meet their Task 1 grader again.
  const t2subs = students.slice(0, 22).map((s, i) =>
    makeSubmission(db, t2.id, s.id, {
      at: new Date(due(-6).getTime() + (i === 3 ? 2 * HOUR + 19 * 60_000 : i === 9 ? 19 * HOUR : -((i % 5) + 1) * HOUR)),
      late: i === 3 || i === 9,
      version: `t2-${s.id}`,
    }),
  );
  // Students 2, 7, 12 (Alpha in Task 1) and 4, 9 (Charlie) meet their Task 1 grader again → rotation warnings.
  const repeats = new Set([1, 6, 11, 3, 8]);
  t2subs.forEach((sub, i) => {
    const g = repeats.has(i) ? team[i % team.length] : team[(i + 1) % team.length];
    makeAllocation(db, t2.id, sub.studentId, g.id, due(-5), admin.id);
    if (i % 3 === 1) {
      makeAnalysis(db, sub, { pass: 11, fail: 2, needsHuman: 1 }, [], due(-4));
      makeGrade(db, t2.id, sub.studentId, g.id, 7 + (i % 4) / 2, { at: due(-3) });
    } else if (i % 3 === 2 && i < 12) {
      makeAnalysis(db, sub, { pass: 9, fail: 2, needsHuman: 3 }, i === 5 ? [{ studentId: students[17].id, score: 0.86, files: ["random_walker.py", "position_calculator.py"] }] : i === 11 ? [{ studentId: students[13].id, score: 0.57 }] : [], due(-4));
      makeDraft(db, t2.id, sub.studentId, g.id, due(-4));
    }
  });

  // Task 3.1: submitted work waiting for "Distribute".
  students.slice(0, 20).forEach((s, i) => {
    if (i === 4) makeSubmission(db, t31.id, s.id, { status: "draft", version: `t31-${s.id}` });
    else if (i === 6) makeSubmission(db, t31.id, s.id, { at: due(-2), extensionUntil: due(3), version: `t31-${s.id}` });
    else makeSubmission(db, t31.id, s.id, { at: new Date(due(-1).getTime() + (i === 11 ? 5 * HOUR : -3 * HOUR)), late: i === 11, version: `t31-${s.id}` });
  });

  // Task 3.2: a few early submissions.
  students.slice(0, 5).forEach((s) => makeSubmission(db, t32.id, s.id, { at: due(-1), version: `t32-${s.id}` }));

  return { courseId: course.id, admin, graders, students, tasks: { t1, t2, t31, t32 } };
}
