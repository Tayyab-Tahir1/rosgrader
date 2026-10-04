import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courseStudents, pendingGraders, sheetGradings, students, tasks, users } from "@/lib/db/schema";
import { canonical } from "@/lib/excel/fingerprint";
import { foldName } from "@/lib/excel/plan";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { linksByEmail } from "./links";
import type { ParsedResponses, SheetSubmission } from "./parse";

/**
 * Responses sheet → history plan (dry run) → apply, like the S19 workbook import: the plan is plain JSON, the dry
 * run's fingerprint must match at apply time (S22), and apply runs in one IMMEDIATE transaction. Students match by the
 * code the app stores (never by name; a code known only from a package name is not trusted). Graders match by email,
 * then by a 6-digit grader code (only on a row without an email: a code against a different email is listed "to
 * confirm", never attributed), then by a pending grader of the course; otherwise they stay a label. The sheet is
 * authoritative for its own rows: rows of the same source that are no longer in it are removed.
 */

type Reader = Pick<Db, "select">;

export type GraderRef =
  /** `byCodeOnly`: matched by the grader code on a row without an email — attributed, but shown to the admin. */
  | { kind: "user"; userId: number; name: string; byCodeOnly?: true }
  | { kind: "pending"; pendingGraderId: number; name: string }
  /** Not attributed. `codeMatch`: the row's grader code is this user's, but its email is not theirs — to confirm. */
  | { kind: "label"; label: string; codeMatch?: { userId: number; name: string } };

export interface PlannedGrading {
  rowKey: string;
  row: number;
  studentId: number;
  studentName: string;
  grader: GraderRef;
  /** Epoch ms. */
  gradedAt: number;
  grade: number | null;
  answers: Record<string, string>;
  commentStudent: string | null;
  commentTeachers: string | null;
  /** The latest grading of this student on this task in the sheet (earlier ones are "earlier grading"). */
  latest: boolean;
  action: "create" | "update" | "unchanged";
}

export interface ResponsesSource {
  kind: "sheet" | "upload";
  /** The linked sheet's id, or UPLOAD_REF: what a run is authoritative for (with the task). */
  ref: string;
}

/** Every upload into a task replaces the task's earlier uploads (the sheet's rows are the sheet's). */
export const UPLOAD_REF = "upload";

/** A stored row of the same source that the sheet no longer has. */
export interface PlannedRemoval {
  rowKey: string;
  studentName: string;
  gradedAt: number;
}

export interface ResponsesPlan {
  taskId: number;
  source: ResponsesSource;
  counts: {
    rows: number;
    matched: number;
    unmatchedStudent: number;
    unmatchedGrader: number;
    /** Grader code matched a user but the row's email is not theirs: kept as a label, listed to confirm. */
    codeOnly: number;
    /** Attributed by the grader code alone, the row having no email: shown so the admin can check. */
    codeNoEmail: number;
    duplicates: number;
    noGrade: number;
    skipped: number;
    create: number;
    update: number;
    unchanged: number;
    remove: number;
  };
  /** Up to 5 examples per category, as short text. */
  samples: { unmatchedStudent: string[]; unmatchedGrader: string[]; codeOnly: string[]; codeNoEmail: string[]; duplicates: string[]; noGrade: string[]; skipped: string[]; remove: string[] };
  entries: PlannedGrading[];
  removals: PlannedRemoval[];
  /** Sheet emails that matched nobody (also code-only ones): what the dry run offers to link. */
  unmatchedEmails: string[];
  /** Sheet-level problems from the parser, said once. */
  warnings: string[];
}

const SAMPLES = 5;
/** The dry run offers at most this many unmatched emails to link at once. */
const MAX_LINKABLE = 50;

export const rowKeyOf = (s: SheetSubmission) => `${s.at}|${s.studentCodeRaw}|${s.graderEmail ?? s.graderCodeRaw}`;

const GRADER_CODE = /^\d{6}$/;

function graderMatcher(db: Reader, courseId: number) {
  const all = db.select({ id: users.id, email: users.email, vouched: users.emailVouched, fullName: users.fullName, graderCode: users.graderCode }).from(users).all();
  // only a vouched email matches by itself: a Moodle profile email could be set to someone else's sheet alias (an
  // admin links it instead — a confirmed suggestion or "This is…")
  const byEmail = new Map(all.flatMap((u) => (u.email && u.vouched ? [[u.email.toLowerCase(), u] as const] : [])));
  const byCode = new Map<string, (typeof all)[number][]>();
  for (const u of all) {
    const digits = u.graderCode?.replace(/\D/g, "");
    if (digits && GRADER_CODE.test(digits)) byCode.set(digits, [...(byCode.get(digits) ?? []), u]);
  }
  const pending = db.select().from(pendingGraders).where(eq(pendingGraders.courseId, courseId)).all();
  const names = new Map(all.map((u) => [u.id, u.fullName]));
  const links = linksByEmail(db);
  const linkedPending = new Map(
    db
      .select()
      .from(pendingGraders)
      // a workbook name belongs to its course: a link to another course's name does not apply here
      .where(and(eq(pendingGraders.courseId, courseId), inArray(pendingGraders.id, [0, ...[...links.values()].flatMap((l) => (l.pendingGraderId === null ? [] : [l.pendingGraderId]))])))
      .all()
      .map((p) => [p.id, p]),
  );
  const asPending = (p: typeof pendingGraders.$inferSelect): GraderRef =>
    p.claimedBy ? { kind: "user", userId: p.claimedBy, name: names.get(p.claimedBy) ?? p.excelName } : { kind: "pending", pendingGraderId: p.id, name: p.excelName };
  return (s: SheetSubmission): GraderRef => {
    const email = s.graderEmail ? byEmail.get(s.graderEmail) : undefined;
    if (email) return { kind: "user", userId: email.id, name: email.fullName };
    // an admin's "this sheet email is …" link (aliases, graders who have not joined)
    const link = s.graderEmail ? links.get(s.graderEmail) : undefined;
    if (link?.userId != null && names.has(link.userId)) return { kind: "user", userId: link.userId, name: names.get(link.userId)! };
    const linked = link?.pendingGraderId != null ? linkedPending.get(link.pendingGraderId) : undefined;
    if (linked) return asPending(linked);
    // a grader code is typed by hand: only an exact 6-digit code of exactly one user, and only when no email says otherwise
    const hits = s.graderCode && GRADER_CODE.test(s.graderCode) ? (byCode.get(s.graderCode) ?? []) : [];
    const byCodeUser = hits.length === 1 ? hits[0] : null;
    if (byCodeUser && !s.graderEmail) return { kind: "user", userId: byCodeUser.id, name: byCodeUser.fullName, byCodeOnly: true };
    // A pending grader has only the workbook's name: compare with the email's local part ("outside.helper@…").
    const local = s.graderEmail ? foldName(s.graderEmail.split("@")[0]) : "";
    const named = local ? pending.filter((p) => p.nameKey === local) : [];
    if (named.length === 1) return asPending(named[0]);
    const label = s.graderEmail ?? (s.graderCodeRaw || "unknown grader");
    return byCodeUser ? { kind: "label", label, codeMatch: { userId: byCodeUser.id, name: byCodeUser.fullName } } : { kind: "label", label };
  };
}

const sample = (list: string[], text: string) => {
  if (list.length < SAMPLES) list.push(text);
};

type Stored = typeof sheetGradings.$inferSelect;

/** Unchanged only when the row is already this source's: a sync takes over what an upload (or another sheet) brought. */
function sameAsStored(e: PlannedGrading, row: Stored, source: ResponsesSource): boolean {
  const g = e.grader;
  return (
    row.source === source.kind &&
    row.sourceRef === source.ref &&
    row.studentId === e.studentId &&
    row.graderUserId === (g.kind === "user" ? g.userId : null) &&
    row.pendingGraderId === (g.kind === "pending" ? g.pendingGraderId : null) &&
    row.graderLabel === labelOf(g) &&
    row.gradedAt.getTime() === e.gradedAt &&
    row.grade === e.grade &&
    canonical(row.answers) === canonical(e.answers) &&
    row.commentStudent === e.commentStudent &&
    row.commentTeachers === e.commentTeachers
  );
}

const labelOf = (g: GraderRef) => (g.kind === "label" ? g.label : g.name);

/** The plan for a task, given the parsed sheet. Pure read; shared by the dry run and the apply. */
export function computeResponsesPlan(db: Reader, taskId: number, parsed: ParsedResponses, source: ResponsesSource): ResponsesPlan {
  const task = db.select({ courseId: tasks.courseId }).from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task?.courseId) throw new DomainError("not_found", "Task not found");
  const roster = db
    .select({ id: students.id, code: students.code, codeSource: students.codeSource, fullName: students.fullName })
    .from(courseStudents)
    .innerJoin(students, eq(students.id, courseStudents.studentId))
    .where(eq(courseStudents.courseId, task.courseId))
    .all();
  const byCode = new Map(roster.flatMap((s) => (s.code && s.codeSource !== "package" ? [[s.code, s] as const] : [])));
  const matchGrader = graderMatcher(db, task.courseId);
  const stored = new Map(db.select().from(sheetGradings).where(eq(sheetGradings.taskId, taskId)).all().map((r) => [r.rowKey, r]));

  const counts: ResponsesPlan["counts"] = {
    rows: parsed.submissions.length,
    matched: 0,
    unmatchedStudent: 0,
    unmatchedGrader: 0,
    codeOnly: 0,
    codeNoEmail: 0,
    duplicates: 0,
    noGrade: 0,
    skipped: parsed.skipped.length,
    create: 0,
    update: 0,
    unchanged: 0,
    remove: 0,
  };
  const samples: ResponsesPlan["samples"] = {
    unmatchedStudent: [],
    unmatchedGrader: [],
    codeOnly: [],
    codeNoEmail: [],
    duplicates: [],
    noGrade: [],
    skipped: parsed.skipped.slice(0, SAMPLES).map((s) => `row ${s.row}: ${s.reason}`),
    remove: [],
  };
  const entries: PlannedGrading[] = [];
  const seenKeys = new Set<string>();
  for (const s of parsed.submissions) {
    const key = rowKeyOf(s);
    if (seenKeys.has(key)) continue; // the very same row twice: one entry
    seenKeys.add(key);
    const grader = matchGrader(s);
    if (grader.kind === "label" && grader.codeMatch) {
      counts.codeOnly += 1;
      sample(samples.codeOnly, `row ${s.row}: ${grader.label} — grader code of ${grader.codeMatch.name}, matched by code only — confirm`);
    } else if (grader.kind === "user" && grader.byCodeOnly) {
      counts.codeNoEmail += 1;
      sample(samples.codeNoEmail, `row ${s.row}: matched ${grader.name} by grader code (no email) — check`);
    } else if (grader.kind === "label") {
      counts.unmatchedGrader += 1;
      sample(samples.unmatchedGrader, `row ${s.row}: ${grader.label}`);
    }
    if (s.grade === null && parsed.gradeColumn) {
      counts.noGrade += 1;
      sample(samples.noGrade, `row ${s.row}: student ${s.studentCodeRaw || "—"}`);
    }
    const student = s.studentCode ? byCode.get(s.studentCode) : undefined;
    if (!student) {
      counts.unmatchedStudent += 1;
      sample(samples.unmatchedStudent, `row ${s.row}: student code “${s.studentCodeRaw || "—"}”`);
      continue;
    }
    counts.matched += 1;
    entries.push({
      rowKey: key,
      row: s.row,
      studentId: student.id,
      studentName: student.fullName,
      grader,
      gradedAt: s.at,
      grade: s.grade,
      answers: s.answers,
      commentStudent: s.commentStudent,
      commentTeachers: s.commentTeachers,
      latest: false,
      action: "create",
    });
  }
  // The latest row per student is the result; earlier rows are "earlier grading" history.
  const latest = new Map<number, PlannedGrading>();
  for (const e of entries) {
    const cur = latest.get(e.studentId);
    if (!cur || e.gradedAt > cur.gradedAt || (e.gradedAt === cur.gradedAt && e.row > cur.row)) latest.set(e.studentId, e);
  }
  for (const e of entries) {
    e.latest = latest.get(e.studentId) === e;
    if (!e.latest) {
      counts.duplicates += 1;
      sample(samples.duplicates, `row ${e.row}: student ${e.studentName} (code ${byCodeOf(roster, e.studentId)}) graded more than once`);
    }
    const row = stored.get(e.rowKey);
    e.action = !row ? "create" : sameAsStored(e, row, source) ? "unchanged" : "update";
    counts[e.action] += 1;
  }
  // The sheet is authoritative for the task's rows of its kind (any earlier sheet id: a relink to a copy takes them
  // over; every upload of the task): those whose key it no longer has are removed. A row still in the sheet stays
  // even when its student no longer matches (a roster or code change). Rows of the other kind are never removed here.
  const kept = seenKeys;
  const names = new Map(roster.map((r) => [r.id, r.fullName]));
  const removals: PlannedRemoval[] = [...stored.values()]
    .filter((r) => r.source === source.kind && !kept.has(r.rowKey))
    .sort((a, b) => a.gradedAt.getTime() - b.gradedAt.getTime() || a.rowKey.localeCompare(b.rowKey))
    .map((r) => ({ rowKey: r.rowKey, studentName: names.get(r.studentId) ?? `student #${r.studentId}`, gradedAt: r.gradedAt.getTime() }));
  counts.remove = removals.length;
  for (const r of removals) sample(samples.remove, `${r.studentName}, graded ${new Date(r.gradedAt).toISOString().slice(0, 16).replace("T", " ")} UTC — no longer in the sheet`);
  const unmatchedEmails = [...new Set(entries.flatMap((e) => (e.grader.kind === "label" && e.grader.label.includes("@") ? [e.grader.label] : [])))]
    .sort()
    .slice(0, MAX_LINKABLE);
  return { taskId, source, counts, samples, entries, removals, unmatchedEmails, warnings: parsed.warnings };
}

const byCodeOf = (roster: { id: number; code: string | null }[], id: number) => roster.find((s) => s.id === id)?.code ?? "—";

export function planResponses(db: Db, actor: Actor, taskId: number, parsed: ParsedResponses, source: ResponsesSource): ResponsesPlan {
  assertAdmin(db, actor);
  return computeResponsesPlan(db, taskId, parsed, source);
}

/** What the dry run promises: any change of the sheet, the source or the app's matches since then changes it. */
export function responsesFingerprint(plan: ResponsesPlan): string {
  return createHash("sha256").update(`rosgrader-responses-v1\n${canonical(plan)}`).digest("hex");
}

export interface ResponsesApplyResult {
  plan: ResponsesPlan;
  applied: { created: number; updated: number; unchanged: number; removed: number };
}

/** Write a plan (inside the caller's transaction): create new rows, update changed ones, remove the gone ones. */
export function writePlan(tx: Pick<Db, "insert" | "update" | "delete">, plan: ResponsesPlan, now: Date): ResponsesApplyResult["applied"] {
  const applied = { created: 0, updated: 0, unchanged: 0, removed: 0 };
  for (const e of plan.entries) {
    if (e.action === "unchanged") {
      applied.unchanged += 1;
      continue;
    }
    const values = {
      studentId: e.studentId,
      graderUserId: e.grader.kind === "user" ? e.grader.userId : null,
      pendingGraderId: e.grader.kind === "pending" ? e.grader.pendingGraderId : null,
      graderLabel: labelOf(e.grader),
      gradedAt: new Date(e.gradedAt),
      grade: e.grade,
      answers: e.answers,
      commentStudent: e.commentStudent,
      commentTeachers: e.commentTeachers,
      source: plan.source.kind,
      sourceRef: plan.source.ref,
      updatedAt: now,
    };
    if (e.action === "create") {
      tx.insert(sheetGradings).values({ ...values, taskId: plan.taskId, rowKey: e.rowKey, importedAt: now }).run();
      applied.created += 1;
    } else {
      tx.update(sheetGradings).set(values).where(and(eq(sheetGradings.taskId, plan.taskId), eq(sheetGradings.rowKey, e.rowKey))).run();
      applied.updated += 1;
    }
  }
  for (const r of plan.removals) {
    tx.delete(sheetGradings)
      .where(and(eq(sheetGradings.taskId, plan.taskId), eq(sheetGradings.rowKey, r.rowKey), eq(sheetGradings.source, plan.source.kind)))
      .run();
    applied.removed += 1;
  }
  return applied;
}

/** Write the plan: one IMMEDIATE transaction, refused when the dry run is stale, audited. */
export function applyResponses(
  db: Db,
  actor: Actor,
  taskId: number,
  parsed: ParsedResponses,
  source: ResponsesSource,
  expected: { fingerprint: string },
  now: Date = new Date(),
): ResponsesApplyResult {
  return db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      assertTaskWritable(tx, taskId);
      const plan = computeResponsesPlan(tx, taskId, parsed, source);
      if (responsesFingerprint(plan) !== expected.fingerprint) {
        throw new DomainError("stale_dry_run", "The sheet or the app's data changed since the dry run — run the dry run again.");
      }
      const applied = writePlan(tx, plan, now);
      audit(tx, { actorId: actor.id, action: "history.import_responses", target: `task:${taskId}`, meta: { source: source.kind, ...plan.counts, ...applied } }, now);
      return { plan, applied };
    },
    { behavior: "immediate" },
  );
}
