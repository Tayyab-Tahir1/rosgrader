import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { type CodeSource, students } from "@/lib/db/schema";

const SIX_DIGITS = /^\d{6}$/;

/** Highest priority first. `manual` (an admin's explicit choice) beats every automatic source. */
export const CODE_PRIORITY: readonly CodeSource[] = ["manual", "moodle", "excel", "package"];

export function normalizeCode(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  return SIX_DIGITS.test(v) ? v : null;
}

/** `ias0220_900001`, `ias02220_900001`, `ias0220_900001_task2.zip` → `900001`; falls back to a lone 6-digit run. */
export function detectCodeFromPackageName(name: string | null | undefined): string | null {
  const text = name ?? "";
  const named = /ias\d*_(\d{6})(?!\d)/i.exec(text);
  if (named) return named[1];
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
    else notes.push(`${source} value "${raw.trim().slice(0, 40)}" is not a 6-digit code`);
  }
  if (valid.length === 0) return { code: null, source: null, conflict: notes.join("; ") || null };
  const winner = valid[0];
  const disagreeing = valid.filter((v) => v.code !== winner.code);
  if (disagreeing.length > 0) {
    notes.unshift(`${winner.source} ${winner.code} ≠ ${disagreeing.map((d) => `${d.source} ${d.code}`).join(", ")}`);
  }
  return { code: winner.code, source: winner.source, conflict: notes.join("; ") || null };
}

type DbLike = Pick<Db, "select" | "update">;

type StudentCodeRow = Pick<typeof students.$inferSelect, "code" | "codeSource" | "codeConflict">;

/** What `applyStudentCode` would store, without touching the DB; `owner` is the student already holding a code. */
export function previewStudentCode(
  row: StudentCodeRow,
  incoming: CodeCandidates,
  ownerOfCode: (code: string) => boolean = () => false,
): ResolvedCode & { changed: boolean } {
  const merged: CodeCandidates = {};
  if (row.code && row.codeSource) merged[row.codeSource] = row.code;
  for (const [source, value] of Object.entries(incoming) as [CodeSource, string | null | undefined][]) {
    if (value !== undefined && value !== null && value.trim() !== "") merged[source] = value;
  }
  let { code, source, conflict } = resolveStudentCode(merged);
  if (code && code !== row.code && ownerOfCode(code)) {
    const note = `code ${code} (${source}) is already assigned to another student`;
    conflict = conflict ? `${conflict}; ${note}` : note;
    code = row.code;
    source = row.codeSource;
  }
  const changed = code !== row.code || source !== row.codeSource || conflict !== row.codeConflict;
  return { code, source, conflict, changed };
}

/**
 * Merge freshly observed code candidates with the code already stored for the student, resolve by priority,
 * and persist code / source / conflict. A code already owned by another student is never assigned (the unique
 * index would reject it) — the conflict note says so instead. Returns true when the row changed.
 */
export function applyStudentCode(db: DbLike, studentId: number, incoming: CodeCandidates): boolean {
  const row = db.select().from(students).where(eq(students.id, studentId)).get();
  if (!row) return false;
  const owns = (code: string) => {
    const owner = db.select({ id: students.id }).from(students).where(eq(students.code, code)).get();
    return !!owner && owner.id !== studentId;
  };
  const next = previewStudentCode(row, incoming, owns);
  if (!next.changed) return false;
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
      const owner = tx.select({ id: students.id, name: students.fullName }).from(students).where(eq(students.code, code)).get();
      if (owner && owner.id !== studentId) throw new DomainError("code_taken", `Code ${code} already belongs to ${owner.name}.`);
      if (row.code === code && row.codeSource === "manual" && row.codeConflict === null) return;
      tx.update(students).set({ code, codeSource: "manual", codeConflict: null }).where(eq(students.id, studentId)).run();
      audit(tx, { actorId: actor.id, action: "student.code_set", target: `student:${studentId}`, meta: { from: row.code, fromSource: row.codeSource, to: code } }, now);
    },
    { behavior: "immediate" },
  );
}
