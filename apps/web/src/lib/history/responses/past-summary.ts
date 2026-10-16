import { and, eq, inArray, isNull } from "drizzle-orm";
import { compareTasks } from "@/lib/allocation/rotation";
import { assertAdmin } from "@/lib/auth/authorize";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { sheetGradings, students, tasks } from "@/lib/db/schema";
import { historyRows, rubricMaxima } from "@/lib/history/rows";
import { HISTORY_STATUSES, type HistorySource, type HistoryStatus } from "@/lib/history/status";
import { type WeekCount, weeklyCounts } from "@/lib/history/weeks";

export type { HistorySource, HistoryStatus } from "@/lib/history/status";

/**
 * S27/S46: a summary of past gradings for My queue → History ("mine") and the admin's course view ("all"), plus the
 * paginated table of /queue/history. The rows are rows.ts's: app grades, imported responses-sheet rows and grading
 * workbook Done marks, one "latest" grading per student and task feeding the numbers. "all" is admins only. The table
 * rows carry no answers or comments (details.ts has them, with its own rules).
 */

type Reader = Pick<Db, "select">;

const BINS = 10;
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
/** The scale of an imported (responses sheet or workbook) grade. */
const IMPORTED_SCALE = 100;

export interface GradeStats {
  /** Gradings (latest per student and task). */
  count: number;
  /** Of those, with a grade. */
  graded: number;
  mean: number | null;
  median: number | null;
  /** Lower and upper quartile (linear interpolation), for the score strip's box. */
  q1: number | null;
  q3: number | null;
  min: number | null;
  max: number | null;
  /** The top of the task's score axis: the sheet's best score, the highest grade, or 100 for imported grades. */
  scaleMax: number;
  /** Ten equal bins over 0–scaleMax (the top value counts in the last; outside values clamp to the ends). */
  bins: number[];
}

/** Latest gradings per review state; "imported" counts sheet, upload and workbook gradings (no review in the app). */
export type StatusCounts = Record<HistoryStatus | "imported", number>;

export interface TaskPastSummary extends GradeStats {
  taskId: number;
  taskTitle: string;
  byStatus: StatusCounts;
  /** The grades behind the numbers, low to high (the score strip's dots). */
  grades: number[];
}

export interface PastGradingRow {
  /** `app:<gradeId>` · `sheet:<id>` · `excel:<taskId>:<studentId>` */
  key: string;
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
  source: HistorySource;
  status: HistoryStatus | null;
  isTest: boolean;
}

export interface PastGradingSummary {
  totals: {
    /** Every listed grading, earlier ones included. */
    gradings: number;
    tasks: number;
    mean: number | null;
    /** The mean as a percentage of each task's scale (tasks graded out of 10 and out of 100 can be compared). */
    meanPct: number | null;
    /** The tasks do not share one scale: compare them in % of each task's maximum. */
    mixedScales: boolean;
    latest: Date | null;
    byStatus: StatusCounts;
    /** Test grades listed (safe mode only). */
    tests: number;
  };
  tasks: TaskPastSummary[];
  /** Gradings per Tallinn week, earlier gradings included (each one was work done that week). */
  weeks: { weeks: WeekCount[]; truncated: boolean };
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
  status?: HistoryStatus;
  source?: HistorySource;
  /** Student name or code, case-insensitive. */
  search?: string;
  sort?: PastSort;
  dir?: "asc" | "desc";
  /** 1-based; clamped to the last page. */
  page?: number;
  pageSize?: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Quantile `p` of sorted `values` by linear interpolation between the closest ranks. */
function quantile(values: readonly number[], p: number): number {
  const at = (values.length - 1) * p;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return values[lo] + (values[hi] - values[lo]) * (at - lo);
}

export function gradeStats(grades: readonly (number | null)[], scaleMax = IMPORTED_SCALE): GradeStats {
  const values = grades.filter((g): g is number => g !== null).sort((a, b) => a - b);
  const scale = scaleMax > 0 ? scaleMax : IMPORTED_SCALE;
  const bins = new Array<number>(BINS).fill(0);
  for (const g of values) bins[Math.min(BINS - 1, Math.max(0, Math.floor((g * BINS) / scale)))] += 1;
  if (values.length === 0) return { count: grades.length, graded: 0, mean: null, median: null, q1: null, q3: null, min: null, max: null, scaleMax: scale, bins };
  return {
    count: grades.length,
    graded: values.length,
    mean: round2(values.reduce((s, g) => s + g, 0) / values.length),
    median: round2(quantile(values, 0.5)),
    q1: round2(quantile(values, 0.25)),
    q3: round2(quantile(values, 0.75)),
    min: values[0],
    max: values[values.length - 1],
    scaleMax: scale,
    bins,
  };
}

function statusCounts(rows: readonly PastGradingRow[]): StatusCounts {
  const out = Object.fromEntries([...HISTORY_STATUSES, "imported"].map((s) => [s, 0])) as StatusCounts;
  for (const r of rows) out[r.status ?? "imported"] += 1;
  return out;
}

function sorter(sort: PastSort, dir: "asc" | "desc"): (a: PastGradingRow, b: PastGradingRow) => number {
  const sign = dir === "asc" ? 1 : -1;
  const byDate = (a: PastGradingRow, b: PastGradingRow) => a.gradedAt.getTime() - b.gradedAt.getTime() || a.key.localeCompare(b.key, "en", { numeric: true });
  const key: Record<PastSort, (a: PastGradingRow, b: PastGradingRow) => number> = {
    date: byDate,
    // ungraded rows last either way
    grade: (a, b) => (a.grade === null ? 1 : b.grade === null ? -1 : 0) * sign || (a.grade ?? 0) - (b.grade ?? 0) || byDate(a, b),
    student: (a, b) => a.studentName.localeCompare(b.studentName, "en", { numeric: true }) || byDate(a, b),
    task: (a, b) => a.taskTitle.localeCompare(b.taskTitle, "en", { numeric: true }) || byDate(a, b),
  };
  return (a, b) => key[sort](a, b) * sign;
}

/** Per task: the stats over the latest gradings, on the task's own scale. */
function perTaskStats(db: Reader, courseTasks: readonly { id: number; title: string }[], rows: readonly PastGradingRow[]): TaskPastSummary[] {
  const rubricMax = rubricMaxima(db, courseTasks.map((t) => t.id));
  return courseTasks.flatMap((t) => {
    const all = rows.filter((r) => r.taskId === t.id);
    if (all.length === 0) return [];
    const latest = all.filter((r) => r.latest);
    const highest = Math.max(0, ...all.flatMap((r) => (r.grade === null ? [] : [r.grade])));
    // the rubric's maximum when every grade fits it; only grades above it (imported ones on the 0–100 sheet scale)
    // widen the axis, to 100 for imported rows — an older sheet row must not squash a task graded out of 10
    const max = rubricMax.get(t.id) ?? 0;
    const imported = latest.some((r) => r.source !== "app") ? IMPORTED_SCALE : 0;
    const scaleMax = Math.ceil(max > 0 && highest <= max ? max : Math.max(highest, imported)) || IMPORTED_SCALE;
    const values = latest.flatMap((r) => (r.grade === null ? [] : [r.grade])).sort((a, b) => a - b);
    return [{ taskId: t.id, taskTitle: t.title, ...gradeStats(latest.map((r) => r.grade), scaleMax), byStatus: statusCounts(latest), grades: values }];
  });
}

function totalsOf(rows: readonly PastGradingRow[], perTask: readonly TaskPastSummary[]): PastGradingSummary["totals"] {
  const latest = rows.filter((r) => r.latest);
  const scale = new Map(perTask.map((t) => [t.taskId, t.scaleMax]));
  const pcts = latest.flatMap((r) => (r.grade === null ? [] : [(r.grade / (scale.get(r.taskId) ?? IMPORTED_SCALE)) * 100]));
  return {
    gradings: rows.length,
    tasks: perTask.length,
    mean: gradeStats(latest.map((r) => r.grade)).mean,
    meanPct: pcts.length ? round2(pcts.reduce((s, p) => s + p, 0) / pcts.length) : null,
    mixedScales: new Set(perTask.map((t) => t.scaleMax)).size > 1,
    latest: rows.reduce<Date | null>((m, r) => (m === null || r.gradedAt > m ? r.gradedAt : m), null),
    byStatus: statusCounts(latest),
    tests: rows.filter((r) => r.isTest).length,
  };
}

function graderBreakdown(db: Reader, rows: readonly PastGradingRow[], taskIds: readonly number[]) {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.graderName, (counts.get(r.graderName) ?? 0) + 1);
  const byGrader = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const unmatched = taskIds.length
    ? db
        .select({ id: sheetGradings.id })
        .from(sheetGradings)
        .where(and(inArray(sheetGradings.taskId, [...taskIds]), isNull(sheetGradings.graderUserId), isNull(sheetGradings.pendingGraderId)))
        .all().length
    : 0;
  return { byGrader, unmatched };
}

function page(rows: readonly PastGradingRow[], query: PastGradingQuery): PastGradingSummary["rows"] {
  const needle = query.search?.trim().toLowerCase() ?? "";
  const filtered = rows.filter(
    (r) =>
      (query.taskId === undefined || r.taskId === query.taskId) &&
      (query.status === undefined || r.status === query.status) &&
      (query.source === undefined || r.source === query.source) &&
      (needle === "" || r.studentName.toLowerCase().includes(needle) || (r.studentCode ?? "").toLowerCase().includes(needle)),
  );
  const sort: PastSort = query.sort && SORTS.includes(query.sort) ? query.sort : "date";
  const dir = query.dir === "asc" || query.dir === "desc" ? query.dir : sort === "date" ? "desc" : "asc";
  const ordered = [...filtered].sort(sorter(sort, dir));
  const whole = (n: number | undefined, fallback: number) => (n !== undefined && Number.isFinite(n) ? Math.floor(n) : fallback);
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, whole(query.pageSize, DEFAULT_PAGE_SIZE)));
  const pages = Math.max(1, Math.ceil(ordered.length / pageSize));
  const at = Math.min(pages, Math.max(1, whole(query.page, 1)));
  return { items: ordered.slice((at - 1) * pageSize, at * pageSize), total: ordered.length, page: at, pageSize };
}

/** My (or, for an admin, everyone's) past gradings in one course: KPIs, per-task stats, weekly activity, one table page. */
export function pastGradingSummary(db: Reader, actor: Actor, query: PastGradingQuery): PastGradingSummary {
  if (query.scope === "all") assertAdmin(db, actor);
  const courseTasks = db.select().from(tasks).where(eq(tasks.courseId, query.courseId)).all().sort(compareTasks);
  const taskIds = courseTasks.map((t) => t.id);
  const titles = new Map(courseTasks.map((t) => [t.id, t.title]));
  const loaded = historyRows(db, actor, query.scope, taskIds);
  const codes = new Map(
    loaded.length === 0
      ? []
      : db
          .select({ id: students.id, code: students.code })
          .from(students)
          .where(inArray(students.id, [...new Set(loaded.map((g) => g.studentId))]))
          .all()
          .map((s) => [s.id, s.code]),
  );
  const rows: PastGradingRow[] = loaded.map((r) => ({
    key: r.key,
    taskId: r.taskId,
    taskTitle: titles.get(r.taskId) ?? `Task #${r.taskId}`,
    studentId: r.studentId,
    studentName: r.studentName,
    studentCode: codes.get(r.studentId) ?? null,
    grade: r.grade,
    gradedAt: r.gradedAt,
    graderName: r.graderName,
    latest: r.latest,
    source: r.source,
    status: r.status,
    isTest: r.isTest,
  }));
  const perTask = perTaskStats(db, courseTasks, rows);
  const breakdown = query.scope === "all" ? graderBreakdown(db, rows, taskIds) : null;
  return {
    totals: totalsOf(rows, perTask),
    tasks: perTask,
    weeks: weeklyCounts(rows.map((r) => r.gradedAt)),
    byGrader: breakdown?.byGrader ?? null,
    unmatched: breakdown?.unmatched ?? null,
    rows: page(rows, query),
  };
}
