import { and, eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { type CodeSource, grades, students } from "@/lib/db/schema";

const SIX_DIGITS = /^\d{6}$/;

/** Highest priority first. `manual` (an admin's explicit choice) beats every automatic source. */
export const CODE_PRIORITY: readonly CodeSource[] = ["manual", "moodle", "excel", "package"];

export function normalizeCode(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  return SIX_DIGITS.test(v) ? v : null;
}

/**
 * S44: the code in Moodle's ID number — six digits, or a matriculation number whose six digits come first
 * (`900001IASM`, the form says "only the six numbers"). Anything else in that free-text field is ignored.
 */
export function codeFromIdnumber(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  return normalizeCode(v) ?? /^(\d{6})[A-Za-z]{2,5}$/.exec(v)?.[1] ?? null;
}

/** `ias0220_900001`, `ias02220_900001`, `ias0220_900001_task2.zip` → `900001`; null for any other name. */
export function namedPackageCode(name: string | null | undefined): string | null {
  return /ias\d*_(\d{6})(?!\d)/i.exec(name ?? "")?.[1] ?? null;
}

/** {@link namedPackageCode}, falling back to a lone 6-digit run. */
export function detectCodeFromPackageName(name: string | null | undefined): string | null {
  const text = name ?? "";
  const named = namedPackageCode(text);
  if (named) return named;
  const runs = text.match(/(?<!\d)\d{6}(?!\d)/g);
  return runs && new Set(runs).size === 1 ? runs[0] : null;
}

export type CodeCandidates = Partial<Record<CodeSource, string | null | undefined>>;

export interface ResolvedCode {
  code: string | null;
  source: CodeSource | null;
  /** Null when all valid sources agree and nothing was malformed. */
  conflict: string | null;
}

/** Pick the winning code by priority and describe any disagreement between sources. */
export function resolveStudentCode(candidates: CodeCandidates): ResolvedCode {
  const valid: { source: CodeSource; code: string }[] = [];
  const notes: string[] = [];
  for (const source of CODE_PRIORITY) {
    const raw = candidates[source];
    if (raw === null || raw === undefined || raw.trim() === "") continue;
    const code = normalizeCode(raw);
    if (code) valid.push({ source, code });
    // Moodle's idnumber is free text that often holds something else: only a 6-digit value counts, the rest is ignored
    else if (source !== "moodle") notes.push(`${source} value "${raw.trim().slice(0, 40)}" is not a 6-digit code`);
  }
  if (valid.length === 0) return { code: null, source: null, conflict: notes.join("; ") || null };
  const winner = valid[0];
  const disagreeing = valid.filter((v) => v.code !== winner.code);
  if (disagreeing.length > 0) {
    notes.unshift(`${winner.source} ${winner.code} ≠ ${disagreeing.map((d) => `${d.source} ${d.code}`).join(", ")}`);
  }
  return { code: winner.code, source: winner.source, conflict: notes.join("; ") || null };
}

type DbLike = Pick<Db, "select" | "update" | "insert">;

type StudentCodeRow = Pick<typeof students.$inferSelect, "code" | "codeSource" | "codeConflict">;

/**
 * What `applyStudentCode` would store, without touching the DB. `ownerOfCode(code, source)` says whether another
 * student holds `code` in a way `source` may not take over (see `blocksCode`).
 */
export function previewStudentCode(
  row: StudentCodeRow,
  incoming: CodeCandidates,
  ownerOfCode: (code: string, source: CodeSource | null) => boolean = () => false,
): ResolvedCode & { changed: boolean } {
  const merged: CodeCandidates = {};
  if (row.code && row.codeSource) merged[row.codeSource] = row.code;
  for (const [source, value] of Object.entries(incoming) as [CodeSource, string | null | undefined][]) {
    if (value !== undefined && value !== null && value.trim() !== "") merged[source] = value;
  }
  let { code, source, conflict } = resolveStudentCode(merged);
  if (code && code !== row.code && ownerOfCode(code, source)) {
    const note = `code ${code} (${source}) is already assigned to another student`;
    conflict = conflict ? `${conflict}; ${note}` : note;
    code = row.code;
    source = row.codeSource;
  }
  const changed = code !== row.code || source !== row.codeSource || conflict !== row.codeConflict;
  return { code, source, conflict, changed };
}

type Holder = { id: number; name: string; codeSource: CodeSource | null };

function holderOf(db: Pick<Db, "select">, code: string, studentId: number): Holder | undefined {
  const h = db.select({ id: students.id, name: students.fullName, codeSource: students.codeSource }).from(students).where(eq(students.code, code)).get();
  return h && h.id !== studentId ? h : undefined;
}

/**
 * A code held through a submission's package name only is a claim anyone could make by naming a zip: any stronger
 * source (excel, moodle, manual) takes it over. A package never takes a code someone else holds.
 */
function blocksCode(holder: Holder | undefined, source: CodeSource | null): boolean {
  if (!holder) return false;
  return holder.codeSource !== "package" || source === "package" || source === null;
}

export interface CodeWriteOptions {
  /** The admin behind the change (manual edit, workbook import); null for automatic sources such as sync. */
  actorId?: number | null;
  now?: Date;
}

/**
 * Move `code` away from a student who held it only through a package name (audited `student.code_reclaimed`). Their
 * saved grades copied the code into their answers (it goes to the responses sheet), so the note says how many still
 * carry it and must be re-saved.
 */
function reclaimCode(db: DbLike, holder: Holder, code: string, toStudentId: number, source: CodeSource, opts: CodeWriteOptions): void {
  const gradesWithCode = db
    .select({ answers: grades.answers })
    .from(grades)
    .where(and(eq(grades.studentId, holder.id), eq(grades.isCurrent, true)))
    .all()
    .filter((g) => Object.values(g.answers ?? {}).some((v) => v === code || (Array.isArray(v) && v.includes(code)))).length;
  const stale = gradesWithCode === 0 ? "" : `; ${gradesWithCode} saved ${gradesWithCode === 1 ? "grade still carries" : "grades still carry"} code ${code} — re-save ${gradesWithCode === 1 ? "it" : "them"}`;
  const note = `package code ${code} was reclaimed by its ${source} owner (another student)${stale}`;
  db.update(students).set({ code: null, codeSource: null, codeConflict: note }).where(eq(students.id, holder.id)).run();
  audit(db, { actorId: opts.actorId ?? null, action: "student.code_reclaimed", target: `student:${holder.id}`, meta: { code, to: toStudentId, source, gradesWithCode } }, opts.now);
}

/**
 * Merge freshly observed code candidates with the code already stored for the student, resolve by priority,
 * and persist code / source / conflict. A code already owned by another student is never assigned (the unique
 * index would reject it) — the conflict note says so instead. Returns true when the row changed.
 */
export function applyStudentCode(db: DbLike, studentId: number, incoming: CodeCandidates, opts: CodeWriteOptions = {}): boolean {
  const row = db.select().from(students).where(eq(students.id, studentId)).get();
  if (!row) return false;
  const next = previewStudentCode(row, incoming, (code, source) => blocksCode(holderOf(db, code, studentId), source));
  if (!next.changed) return false;
  // a stronger source won a code a classmate holds only through a package name: it moves to its rightful owner
  const holder = next.code && next.code !== row.code ? holderOf(db, next.code, studentId) : undefined;
  if (holder && next.code && next.source) reclaimCode(db, holder, next.code, studentId, next.source, opts);
  db.update(students)
    .set({ code: next.code, codeSource: next.source, codeConflict: next.conflict })
    .where(eq(students.id, studentId))
    .run();
  return true;
}

/**
 * An admin's explicit code for a student (Admin → Students inline edit). Six digits only; a code another student
 * holds is refused rather than noted. Stored as `manual`, which outranks every automatic source, and the conflict
 * note is cleared: the admin has decided. Audited `student.code_set`.
 */
export function setManualCode(db: Db, actor: Actor, studentId: number, raw: string, now: Date = new Date()): void {
  const code = normalizeCode(raw);
  if (!code) throw new DomainError("invalid_code", "A student code is exactly six digits.");
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const row = tx.select().from(students).where(eq(students.id, studentId)).get();
      if (!row) throw new DomainError("student_not_found", "Student not found");
      const holder = holderOf(tx, code, studentId);
      if (blocksCode(holder, "manual")) throw new DomainError("code_taken", `Code ${code} already belongs to ${holder!.name}.`);
      if (holder) reclaimCode(tx, holder, code, studentId, "manual", { actorId: actor.id, now });
      if (row.code === code && row.codeSource === "manual" && row.codeConflict === null) return;
      tx.update(students).set({ code, codeSource: "manual", codeConflict: null }).where(eq(students.id, studentId)).run();
      audit(tx, { actorId: actor.id, action: "student.code_set", target: `student:${studentId}`, meta: { from: row.code, fromSource: row.codeSource, to: code } }, now);
    },
    { behavior: "immediate" },
  );
}
