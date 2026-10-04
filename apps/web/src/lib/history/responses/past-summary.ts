import { and, eq, inArray, isNull } from "drizzle-orm";
import { compareTasks } from "@/lib/allocation/rotation";
import { assertAdmin } from "@/lib/auth/authorize";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { sheetGradings, students, tasks } from "@/lib/db/schema";
import { visiblePastGradings } from "./visible";

/**
 * S27: a summary of imported past gradings for My queue → History ("mine") and the admin's course view ("all"), plus
 * the paginated table of /queue/history. Visibility is visible.ts's: "mine" is the actor's own gradings; "all" is
 * admins only. The table rows carry no answers or comments — the student's review page shows those, with its own rules.
 */

type Reader = Pick<Db, "select">;

const BINS = 10;
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

export interface GradeStats {
  /** Gradings (latest per student and task). */
  count: number;
  /** Of those, with a grade. */
  graded: number;
  mean: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
  /** Ten 10-point bins over 0–100 (100 counts in the last; outside values clamp to the ends). */
  bins: number[];
}

export interface TaskPastSummary extends GradeStats {
  taskId: number;
  taskTitle: string;
}

export interface PastGradingRow {
  id: number;
  taskId: number;
  taskTitle: string;
  studentId: number;
  studentName: string;
  studentCode: string | null;
  grade: number | null;
  gradedAt: Date;
  /** "Another grader (not in the app)" for graders; admins see the sheet's email for unlinked rows. */
  graderName: string;
  /** False for an earlier grading of the same student and task. */
  latest: boolean;
  source: "upload" | "sheet";
}

export interface PastGradingSummary {
  totals: { gradings: number; tasks: number; mean: number | null; latest: Date | null };
  tasks: TaskPastSummary[];
  /** "all" only: gradings per grader, most first. */
  byGrader: { name: string; count: number }[] | null;
  /** "all" only: rows kept under a sheet email that matches nobody. */
  unmatched: number | null;
  rows: { items: PastGradingRow[]; total: number; page: number; pageSize: number };
}

export const SORTS = ["date", "grade", "student", "task"] as const;
export type PastSort = (typeof SORTS)[number];

export interface PastGradingQuery {
  scope: "mine" | "all";
  courseId: number;
  taskId?: number;
  /** Student name or code, case-insensitive. */
  search?: string;
  sort?: PastSort;
  dir?: "asc" | "desc";
  /** 1-based; clamped to the last page. */
  page?: number;
  pageSize?: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function gradeStats(grades: readonly (number | null)[]): GradeStats {
  const values = grades.filter((g): g is number => g !== null).sort((a, b) => a - b);
  const bins = new Array<number>(BINS).fill(0);
  for (const g of values) bins[Math.min(BINS - 1, Math.max(0, Math.floor(g / (100 / BINS))))] += 1;
  if (values.length === 0) return { count: grades.length, graded: 0, mean: null, median: null, min: null, max: null, bins };
  const mid = Math.floor(values.length / 2);
  const median = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  return {
    count: grades.length,
    graded: values.length,
    mean: round2(values.reduce((s, g) => s + g, 0) / values.length),
    median: round2(median),
    min: values[0],
    max: values[values.length - 1],
    bins,
  };
}

function sorter(sort: PastSort, dir: "asc" | "desc"): (a: PastGradingRow, b: PastGradingRow) => number {
  const sign = dir === "asc" ? 1 : -1;
  const byDate = (a: PastGradingRow, b: PastGradingRow) => a.gradedAt.getTime() - b.gradedAt.getTime() || a.id - b.id;
  const key: Record<PastSort, (a: PastGradingRow, b: PastGradingRow) => number> = {
    date: byDate,
    // ungraded rows last either way
    grade: (a, b) => (a.grade === null ? 1 : b.grade === null ? -1 : 0) * sign || (a.grade ?? 0) - (b.grade ?? 0) || byDate(a, b),
    student: (a, b) => a.studentName.localeCompare(b.studentName, "en", { numeric: true }) || byDate(a, b),
    task: (a, b) => a.taskTitle.localeCompare(b.taskTitle, "en", { numeric: true }) || byDate(a, b),
  };
  return (a, b) => key[sort](a, b) * sign;
}

/** My (or, for an admin, everyone's) imported past gradings in one course: KPIs, per-task stats and one table page. */
export function pastGradingSummary(db: Reader, actor: Actor, query: PastGradingQuery): PastGradingSummary {
  if (query.scope === "all") assertAdmin(db, actor);
  const courseTasks = db.select().from(tasks).where(eq(tasks.courseId, query.courseId)).all().sort(compareTasks);
  const taskIds = courseTasks.map((t) => t.id);
  const visible = visiblePastGradings(db, actor, query.scope, taskIds);
  const codes = new Map(
    visible.length === 0
      ? []
      : db
          .select({ id: students.id, code: students.code })
          .from(students)
          .where(inArray(students.id, [...new Set(visible.map((g) => g.studentId))]))
          .all()
          .map((s) => [s.id, s.code]),
  );
  const rows: PastGradingRow[] = visible.map((g) => ({
    id: g.id,
    taskId: g.taskId,
    taskTitle: g.taskTitle,
    studentId: g.studentId,
    studentName: g.studentName,
    studentCode: codes.get(g.studentId) ?? null,
    grade: g.grade,
    gradedAt: g.gradedAt,
    graderName: g.graderName,
    latest: g.latest,
    source: g.source,
  }));

  // stats over the latest grading per (task, student): an earlier grading of the same work does not count twice
  const latest = rows.filter((r) => r.latest);
  const perTask = courseTasks.flatMap((t) => {
    const of = latest.filter((r) => r.taskId === t.id);
    return of.length ? [{ taskId: t.id, taskTitle: t.title, ...gradeStats(of.map((r) => r.grade)) }] : [];
  });
  const newest = rows.reduce<Date | null>((m, r) => (m === null || r.gradedAt > m ? r.gradedAt : m), null);
  const totals = { gradings: rows.length, tasks: perTask.length, mean: gradeStats(latest.map((r) => r.grade)).mean, latest: newest };

  let byGrader: PastGradingSummary["byGrader"] = null;
  let unmatched: number | null = null;
  if (query.scope === "all") {
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.graderName, (counts.get(r.graderName) ?? 0) + 1);
    byGrader = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    unmatched = taskIds.length
      ? db
          .select({ id: sheetGradings.id })
          .from(sheetGradings)
          .where(and(inArray(sheetGradings.taskId, taskIds), isNull(sheetGradings.graderUserId), isNull(sheetGradings.pendingGraderId)))
          .all().length
      : 0;
  }

  const needle = query.search?.trim().toLowerCase() ?? "";
  const filtered = rows.filter(
    (r) => (query.taskId === undefined || r.taskId === query.taskId) && (needle === "" || r.studentName.toLowerCase().includes(needle) || (r.studentCode ?? "").includes(needle)),
  );
  const sort: PastSort = query.sort && SORTS.includes(query.sort) ? query.sort : "date";
  const dir = query.dir === "asc" || query.dir === "desc" ? query.dir : sort === "date" ? "desc" : "asc";
  const ordered = [...filtered].sort(sorter(sort, dir));
  const whole = (n: number | undefined, fallback: number) => (n !== undefined && Number.isFinite(n) ? Math.floor(n) : fallback);
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, whole(query.pageSize, DEFAULT_PAGE_SIZE)));
  const pages = Math.max(1, Math.ceil(ordered.length / pageSize));
  const page = Math.min(pages, Math.max(1, whole(query.page, 1)));
  return {
    totals,
    tasks: perTask,
    byGrader,
    unmatched,
    rows: { items: ordered.slice((page - 1) * pageSize, page * pageSize), total: ordered.length, page, pageSize },
  };
}
