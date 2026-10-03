import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { type Task, tasks } from "@/lib/db/schema";
import { assertTaskWritable } from "@/lib/moodle/course-guard";

export const DAY_MS = 24 * 60 * 60 * 1000;
/** Without an explicit grade-by date, grading is due this long after the Moodle due date. */
export const DEFAULT_GRADE_BY_DAYS = 7;
const ZONE = "Europe/Tallinn";
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function wallClock(at: Date): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const p = Object.fromEntries(PARTS.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}

/** Tallinn's offset from UTC at that instant, in ms (+3 h in summer, +2 h in winter). */
function offsetMs(at: Date): number {
  const w = wallClock(at);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(at.getTime() / 1000) * 1000;
}

const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

/** "2026-10-15" → its parts; refuses other shapes, impossible days (2026-02-31) and years outside 2000–2100. */
function parseDay(day: string): { y: number; mo: number; d: number } {
  const match = DAY_RE.exec(day);
  const [y, mo, d] = match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [0, 0, 0];
  const real = new Date(Date.UTC(y, mo - 1, d));
  if (!match || y < MIN_YEAR || y > MAX_YEAR || real.getUTCMonth() !== mo - 1 || real.getUTCDate() !== d) {
    throw new DomainError("invalid_date", "Use a real date like 2026-10-15");
  }
  return { y, mo, d };
}

/** The instant at which Tallinn's wall clock reads `day` hh:mm:ss.ms. */
export function tallinnTime(day: string, h: number, m = 0, s = 0, ms = 0): Date {
  const { y, mo, d } = parseDay(day);
  const guess = Date.UTC(y, mo - 1, d, h, m, s, ms);
  const first = guess - offsetMs(new Date(guess));
  return new Date(guess - offsetMs(new Date(first)));
}

/** The Tallinn calendar day of an instant, "2026-10-15". */
export function tallinnDay(at: Date): string {
  const w = wallClock(at);
  return `${w.y}-${String(w.mo).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`;
}

/** `day` shifted by whole calendar days. */
export function addDays(day: string, n: number): string {
  const { y, mo, d } = parseDay(day);
  return new Date(Date.UTC(y, mo - 1, d + n)).toISOString().slice(0, 10);
}

/** A grade-by date is a whole Tallinn day: stored as its last millisecond. */
export function gradeByEndOfDay(day: string): Date {
  return tallinnTime(day, 23, 59, 59, 999);
}

/**
 * The explicit grade-by date, else the end of the Tallinn day 7 days after the due date (a whole day, so the "on the
 * day" reminder has its morning whatever the due time); null when the task has neither.
 */
export function effectiveGradeBy(task: Pick<Task, "gradeByAt" | "dueAt">): Date | null {
  if (task.gradeByAt) return task.gradeByAt;
  return task.dueAt ? gradeByEndOfDay(addDays(tallinnDay(task.dueAt), DEFAULT_GRADE_BY_DAYS)) : null;
}

/** Admin → Task settings: set (YYYY-MM-DD) or clear (null = back to the default) a task's grade-by date. Audited. */
export function setGradeBy(db: Db, actor: Actor, taskId: number, day: string | null, now: Date = new Date()): void {
  const value = day === null || day.trim() === "" ? null : gradeByEndOfDay(day.trim());
  db.transaction((tx) => {
    assertAdmin(tx, actor);
    assertTaskWritable(tx, taskId);
    const before = tx.select({ at: tasks.gradeByAt }).from(tasks).where(eq(tasks.id, taskId)).get();
    tx.update(tasks).set({ gradeByAt: value }).where(eq(tasks.id, taskId)).run();
    audit(tx, { actorId: actor.id, action: "task.grade_by", target: `task:${taskId}`, meta: { from: before?.at?.toISOString() ?? null, to: value?.toISOString() ?? null } }, now);
  });
}
