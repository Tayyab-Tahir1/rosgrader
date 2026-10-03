import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { type PendingGrader, pendingAllocations, pendingGraders } from "@/lib/db/schema";

type Reader = Pick<Db, "select">;

/** Workbook names are untrusted: longer names are cut, and one import may create at most this many new ones. */
export const MAX_EXCEL_NAME = 80;
export const MAX_NEW_PENDING_GRADERS = 200;

export function clipExcelName(name: string): string {
  return name.trim().slice(0, MAX_EXCEL_NAME);
}

type Writer = Pick<Db, "select" | "insert" | "update">;

/** A workbook grader with no account, kept with their rows until an invite made for them is redeemed (S19). */
export interface PendingGraderPlan {
  excelName: string;
  nameKey: string;
  /** False when an earlier import already created this pending grader. */
  isNew: boolean;
  students: number;
  tasks: number;
  /** "Kept for Dimitris until they join (2 students across 3 tasks)". */
  label: string;
}

export interface PendingAllocationChange {
  task: string;
  taskId: number;
  student: { studentId: number; name: string };
  excelName: string;
  nameKey: string;
  action: "add" | "change" | "unchanged";
}

/** The course's pending graders by `nameKey`, claimed or not. */
export function pendingGradersOf(db: Reader, courseId: number): Map<string, PendingGrader> {
  return new Map(db.select().from(pendingGraders).where(eq(pendingGraders.courseId, courseId)).all().map((p) => [p.nameKey, p]));
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function pendingLabel(excelName: string, students: number, tasks: number): string {
  return `Kept for ${excelName} until they join (${plural(students, "student")} across ${plural(tasks, "task")})`;
}

/** What storing this workbook row for a pending grader would do. */
export function pendingRowAction(db: Reader, existing: Map<string, PendingGrader>, taskId: number, studentId: number, nameKey: string): PendingAllocationChange["action"] {
  const cur = db
    .select({ pendingGraderId: pendingAllocations.pendingGraderId })
    .from(pendingAllocations)
    .where(and(eq(pendingAllocations.taskId, taskId), eq(pendingAllocations.studentId, studentId)))
    .get();
  if (!cur) return "add";
  return existing.get(nameKey)?.id === cur.pendingGraderId ? "unchanged" : "change";
}

/** The pending row for this cell when it belongs to a not-yet-claimed name (one a real user may now take over). */
export function unclaimedPendingRow(db: Reader, existing: Map<string, PendingGrader>, taskId: number, studentId: number): { id: number; excelName: string } | null {
  const cur = db
    .select({ id: pendingAllocations.id, pendingGraderId: pendingAllocations.pendingGraderId })
    .from(pendingAllocations)
    .where(and(eq(pendingAllocations.taskId, taskId), eq(pendingAllocations.studentId, studentId)))
    .get();
  if (!cur) return null;
  const owner = [...existing.values()].find((p) => p.id === cur.pendingGraderId);
  return owner && owner.claimedBy === null ? { id: cur.id, excelName: owner.excelName } : null;
}

/** Group the planned rows per pending grader for the dry run. */
export function summarisePending(changes: PendingAllocationChange[], existing: Map<string, PendingGrader>): PendingGraderPlan[] {
  const by = new Map<string, { excelName: string; students: Set<number>; tasks: Set<number> }>();
  for (const c of changes) {
    const entry = by.get(c.nameKey) ?? { excelName: c.excelName, students: new Set<number>(), tasks: new Set<number>() };
    entry.students.add(c.student.studentId);
    entry.tasks.add(c.taskId);
    by.set(c.nameKey, entry);
  }
  return [...by].map(([nameKey, e]) => ({
    excelName: e.excelName,
    nameKey,
    isNew: !existing.has(nameKey),
    students: e.students.size,
    tasks: e.tasks.size,
    label: pendingLabel(e.excelName, e.students.size, e.tasks.size),
  }));
}

/** Create missing pending graders and write their rows; returns how many rows were written. */
export function applyPendingHistory(tx: Writer, courseId: number, changes: PendingAllocationChange[], now: Date): number {
  const ids = new Map([...pendingGradersOf(tx, courseId)].map(([k, p]) => [k, p.id]));
  let written = 0;
  for (const c of changes) {
    if (c.action === "unchanged") continue;
    let id = ids.get(c.nameKey);
    if (id === undefined) {
      id = tx.insert(pendingGraders).values({ courseId, excelName: c.excelName, nameKey: c.nameKey, createdAt: now }).returning({ id: pendingGraders.id }).get().id;
      ids.set(c.nameKey, id);
    }
    tx.insert(pendingAllocations)
      .values({ taskId: c.taskId, studentId: c.student.studentId, pendingGraderId: id })
      .onConflictDoUpdate({ target: [pendingAllocations.taskId, pendingAllocations.studentId], set: { pendingGraderId: id } })
      .run();
    written += 1;
  }
  return written;
}
