import { and, desc, eq, inArray } from "drizzle-orm";
import { assertAdmin } from "@/lib/auth/authorize";
import type { Actor } from "@/lib/auth/types";
import { parseReport, similarityHits, similarityLevel, type SimilarityLevel } from "@/lib/checker-client/report";
import type { Db } from "@/lib/db/db";
import { allocations, analysisRuns, grades, students, submissions, users } from "@/lib/db/schema";
import { taskSettingsOf } from "./settings";

type Reader = Pick<Db, "select">;

export interface SimilaritySide {
  studentId: number;
  name: string;
  code: string | null;
  grader: string | null;
  graded: boolean;
}

export interface SimilarityPair {
  a: SimilaritySide;
  b: SimilaritySide;
  score: number;
  level: Exclude<SimilarityLevel, "none">;
  sharedFiles: string[];
}

/**
 * Pairs of students of a task whose latest analysis (current submission version) reports a similarity at or above
 * the task's flag threshold. A pair seen from both sides is listed once with the higher score. Admin only.
 */
export function similarityPairs(db: Reader, actor: Actor, taskId: number): { pairs: SimilarityPair[]; analysed: number; thresholds: { flag: number; strong: number } } {
  assertAdmin(db, actor);
  const thresholds = taskSettingsOf(db, taskId).similarity;
  const subs = db.select().from(submissions).where(eq(submissions.taskId, taskId)).all();
  const ids = subs.map((s) => s.id);
  const runs = ids.length
    ? db.select().from(analysisRuns).where(and(inArray(analysisRuns.submissionId, ids), eq(analysisRuns.status, "done"))).orderBy(desc(analysisRuns.id)).all()
    : [];
  const people = new Map(db.select({ id: students.id, name: students.fullName, code: students.code }).from(students).all().map((s) => [s.id, s]));
  const names = new Map(db.select({ id: users.id, name: users.fullName }).from(users).all().map((u) => [u.id, u.name]));
  const allocBy = new Map(db.select().from(allocations).where(eq(allocations.taskId, taskId)).all().map((a) => [a.studentId, a.graderId]));
  const gradeBy = new Map(
    db
      .select()
      .from(grades)
      .where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true)))
      .all()
      .map((g) => [g.studentId, g.graderId]),
  );
  const side = (studentId: number): SimilaritySide => {
    const graderId = gradeBy.get(studentId) ?? allocBy.get(studentId) ?? null;
    return {
      studentId,
      name: people.get(studentId)?.name ?? `Student #${studentId}`,
      code: people.get(studentId)?.code ?? null,
      grader: graderId === null ? null : (names.get(graderId) ?? null),
      graded: gradeBy.has(studentId),
    };
  };
  const best = new Map<string, SimilarityPair>();
  let analysed = 0;
  for (const sub of subs) {
    const run = runs.find((r) => r.submissionId === sub.id && r.versionHash === sub.versionHash);
    const report = run ? parseReport(run.report) : null;
    if (!report) continue;
    analysed += 1;
    for (const hit of similarityHits(report)) {
      const level = similarityLevel(hit.score, thresholds);
      if (level === "none" || hit.studentId === sub.studentId) continue;
      const [x, y] = sub.studentId < hit.studentId ? [sub.studentId, hit.studentId] : [hit.studentId, sub.studentId];
      const key = `${x}:${y}`;
      const prev = best.get(key);
      if (!prev || hit.score > prev.score) {
        best.set(key, { a: side(x), b: side(y), score: hit.score, level, sharedFiles: [...new Set([...(prev?.sharedFiles ?? []), ...hit.sharedFiles])] });
      }
    }
  }
  return { pairs: [...best.values()].sort((p, q) => q.score - p.score), analysed, thresholds };
}
