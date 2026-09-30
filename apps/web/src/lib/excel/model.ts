import { eq, inArray } from "drizzle-orm";
import { assertAdmin } from "@/lib/auth/authorize";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, courseStudents, grades, gradingMarks, students, submissions, tasks, users } from "@/lib/db/schema";
import { exportGradingWorkbook } from "./export";
import { foldName } from "./plan";
import type { GradingRow, GradingWorkbook, OverviewRow } from "./types";

const nameParts = (s: { firstName: string | null; lastName: string | null; fullName: string }) => {
  if (s.firstName !== null || s.lastName !== null) return { first: s.firstName ?? "", last: s.lastName ?? "" };
  const [first, ...rest] = s.fullName.split(" ");
  return { first, last: rest.join(" ") };
};

/** Assemble the workbook model (Task sheets + Overview) for a course from the app's own data. Admin only. */
export function buildExportModel(db: Db, actor: Actor, courseId: number): GradingWorkbook {
  assertAdmin(db, actor);
  const courseTasks = db.select().from(tasks).where(eq(tasks.courseId, courseId)).all()
    .sort((a, b) => a.sortOrder - b.sortOrder || a.slug.localeCompare(b.slug, "en", { numeric: true }));
  const roster = db
    .select({ s: students })
    .from(courseStudents)
    .innerJoin(students, eq(students.id, courseStudents.studentId))
    .where(eq(courseStudents.courseId, courseId))
    .all()
    .map((r) => r.s)
    .sort((a, b) => {
      const pa = nameParts(a);
      const pb = nameParts(b);
      return foldName(pa.last).localeCompare(foldName(pb.last)) || foldName(pa.first).localeCompare(foldName(pb.first));
    });
  const taskIds = courseTasks.map((t) => t.id);
  const subs = taskIds.length ? db.select().from(submissions).where(inArray(submissions.taskId, taskIds)).all() : [];
  const allocs = taskIds.length ? db.select().from(allocations).where(inArray(allocations.taskId, taskIds)).all() : [];
  const marks = taskIds.length ? db.select().from(gradingMarks).where(inArray(gradingMarks.taskId, taskIds)).all() : [];
  const current = taskIds.length ? db.select().from(grades).where(inArray(grades.taskId, taskIds)).all().filter((g) => g.isCurrent) : [];
  const graderFirst = new Map(db.select().from(users).all().map((u) => [u.id, u.fullName.split(" ")[0]]));
  const key = (t: number, s: number) => `${t}:${s}`;
  const subBy = new Map(subs.map((x) => [key(x.taskId, x.studentId), x]));
  const allocBy = new Map(allocs.map((x) => [key(x.taskId, x.studentId), x]));
  const markBy = new Map(marks.map((x) => [key(x.taskId, x.studentId), x]));
  const gradeBy = new Map(current.map((x) => [key(x.taskId, x.studentId), x]));

  const overview: OverviewRow[] = roster.map((s) => ({ ...rowIdentity(s), tasks: {} }));
  const sheets = courseTasks.map((task) => {
    const rows: GradingRow[] = roster.map((s, i) => {
      const k = key(task.id, s.id);
      const sub = subBy.get(k);
      const grade = gradeBy.get(k);
      const mark = markBy.get(k);
      const alloc = allocBy.get(k);
      const done = grade !== undefined || mark?.done === true;
      overview[i].tasks[task.slug] = done;
      return {
        ...rowIdentity(s),
        submitted: sub?.status === "submitted" || sub?.status === "reopened",
        grader: alloc ? graderFirst.get(alloc.graderId) ?? "" : "",
        done,
        comments: mark?.comments ?? grade?.commentTeachers ?? "",
      };
    });
    return { slug: task.slug, sheetName: task.title, rows };
  });
  return { tasks: sheets, overview, warnings: [] };
}

function rowIdentity(s: typeof students.$inferSelect) {
  const { first, last } = nameParts(s);
  return { firstName: first, lastName: last, packageNumber: s.code ?? "" };
}

/** `.xlsx` bytes of the course's grading workbook in the original layout. */
export async function exportCourseWorkbook(db: Db, actor: Actor, courseId: number): Promise<Buffer> {
  return exportGradingWorkbook(buildExportModel(db, actor, courseId));
}
