import { and, eq, inArray } from "drizzle-orm";
import { assertAdmin } from "@/lib/auth/authorize";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courseStudents, grades, students, tasks, users } from "@/lib/db/schema";
import { compareTasks } from "@/lib/allocation/rotation";
import { loadScores, scoreKey } from "./repo";
import { round2 } from "./score";

/** CSV cell: quoted, and formula-looking text neutralised so spreadsheets never evaluate it. */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) || text !== String(value) ? `"${text.replace(/"/g, '""')}"` : text;
}

const HEADER = ["Task", "Student", "Code", "Grader", "Rubric score", "Adjustments", "Adjustment reasons", "Override", "Override reason", "Computed", "Final"];

/** Course scores with every part visible (rubric, adjustments, override → computed vs final). Admin only. */
export function scoresCsv(db: Pick<Db, "select">, actor: Actor, courseId: number): string {
  assertAdmin(db, actor);
  const taskList = db.select().from(tasks).where(eq(tasks.courseId, courseId)).all().filter((t) => !t.removedAt).sort(compareTasks);
  const ids = taskList.map((t) => t.id);
  const scores = loadScores(db, ids);
  const roster = db
    .select({ id: students.id, name: students.fullName, code: students.code })
    .from(courseStudents)
    .innerJoin(students, eq(students.id, courseStudents.studentId))
    .where(eq(courseStudents.courseId, courseId))
    .all()
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const names = new Map(db.select({ id: users.id, name: users.fullName }).from(users).all().map((u) => [u.id, u.name]));
  const graderOf = new Map(
    ids.length
      ? db
          .select({ t: grades.taskId, s: grades.studentId, g: grades.graderId })
          .from(grades)
          .where(and(inArray(grades.taskId, ids), eq(grades.isCurrent, true)))
          .all()
          .map((r) => [scoreKey(r.t, r.s), r.g])
      : [],
  );
  const lines = [HEADER.map(csvCell).join(",")];
  for (const t of taskList) {
    for (const s of roster) {
      const sc = scores.get(scoreKey(t.id, s.id));
      if (!sc) continue;
      const g = graderOf.get(scoreKey(t.id, s.id));
      lines.push(
        [
          t.title,
          s.name,
          s.code,
          g ? (names.get(g) ?? "") : "",
          sc.rubricScore,
          sc.adjustments.length ? round2(sc.adjustmentTotal) : "",
          sc.adjustments.map((a) => `${a.points > 0 ? "+" : ""}${a.points} ${a.reason}`).join("; "),
          sc.override?.value ?? "",
          sc.override?.reason ?? "",
          sc.computed,
          sc.final,
        ]
          .map(csvCell)
          .join(","),
      );
    }
  }
  return `${lines.join("\r\n")}\r\n`;
}
