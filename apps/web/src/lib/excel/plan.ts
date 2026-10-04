import { and, eq, inArray } from "drizzle-orm";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import {
  allocations,
  courseStudents,
  gradingMarks,
  pendingAllocations,
  type PendingGrader,
  type Student,
  students,
  tasks,
  type User,
  users,
} from "@/lib/db/schema";
import { assertCourseWritable } from "@/lib/moodle/course-guard";
import { detectCodeFromPackageName, previewStudentCode, applyStudentCode } from "@/lib/moodle/student-code";
import {
  applyPendingHistory,
  clipExcelName,
  MAX_NEW_PENDING_GRADERS,
  type PendingAllocationChange,
  type PendingGraderPlan,
  pendingGradersOf,
  pendingRowAction,
  summarisePending,
  unclaimedPendingRow,
} from "./pending";
import { importFingerprint } from "./fingerprint";
import type { GradingRow, GradingWorkbook } from "./types";

/** Lower-case, strip diacritics, collapse whitespace — for forgiving name comparison. */
export function foldName(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** A name's folded tokens, apostrophes dropped (`O'Brien` → `obrien`), hyphens splitting (`Smith-Jones` → `smith jones`). */
export function nameTokens(s: string): Set<string> {
  return new Set(foldName(s.replace(/['’ʼ`]/g, "")).split(" ").filter(Boolean));
}

const TOLERANT_MIN_TOKENS = 2;

/** All tokens of the shorter name are in the longer one, and the shorter has at least two (order and middle names ignored). */
function tokensMatch(a: Set<string>, b: Set<string>): boolean {
  const [short, long] = a.size <= b.size ? [a, b] : [b, a];
  return short.size >= TOLERANT_MIN_TOKENS && [...short].every((t) => long.has(t));
}

export type GraderMatch =
  | { excelName: string; status: "matched"; userId: number; userName: string }
  | { excelName: string; status: "ambiguous"; candidates: { userId: number; userName: string }[] }
  /** No account yet: their rows are kept for them (S19) until an invite made for this name is redeemed. */
  | { excelName: string; status: "pending"; nameKey: string }
  | { excelName: string; status: "unmatched" };

export interface StudentRef {
  studentId: number;
  name: string;
}

export interface ImportPlan {
  courseId: number;
  /** Students in the workbook that exist in the course roster. */
  matchedStudents: number;
  unmatchedStudents: { sheet: string; row: number; name: string; reason: "not_in_course" | "ambiguous" }[];
  /** Rows whose name matched only by the tolerant fallback (order, middle names, accents), for the admin to check. */
  tolerantMatches: { sheet: string; row: number; name: string; studentId: number; student: string }[];
  /** Task sheets with no task of that slug in this course. */
  unknownTaskSheets: string[];
  graderMatches: GraderMatch[];
  codeChanges: {
    student: StudentRef;
    from: string | null;
    to: string | null;
    source: string | null;
    conflict: string | null;
    /** The Excel-sourced code to hand to `applyStudentCode`. */
    incoming: string;
  }[];
  allocationChanges: {
    task: string;
    taskId: number;
    student: StudentRef;
    action: "add" | "change" | "unchanged";
    from: string | null;
    to: string;
    graderId: number;
    /** An unclaimed pending row for this cell, retired once this user holds the cell. */
    retiresPendingRow: { id: number; excelName: string } | null;
  }[];
  markChanges: {
    task: string;
    taskId: number;
    student: StudentRef;
    action: "add" | "update" | "unchanged" | "kept_manual";
    done: boolean;
    comments: string | null;
    /** The row's "HW submitted" and the Overview cell; null = blank (never overwrites a stored value). */
    hwSubmitted: boolean | null;
    overviewDone: boolean | null;
  }[];
  /** Graders without an account whose rows are kept for them, and those rows. */
  pendingGraders: PendingGraderPlan[];
  pendingAllocationChanges: PendingAllocationChange[];
  /** Pending rows a real user now takes over (their allocation lands on that cell); removed on apply. */
  pendingRetired: number;
  /** The same, per workbook name and user, for the dry run ("N rows kept for Dimitris will be replaced by …"). */
  retirements: { excelName: string; userName: string; rows: number }[];
  /** Codes an Excel code takes from a classmate who held them only through a package name. */
  codeReclaims: { code: string; holder: string; to: string; outsideCourse: boolean }[];
  /** Overview cells that contradict the task sheets. */
  overviewMismatches: { student: string; task: string; overview: boolean | null; sheet: boolean | null }[];
  warnings: string[];
}

interface Context {
  roster: Student[];
  byCode: Map<string, Student[]>;
  byName: Map<string, Student[]>;
  /** Each student's name token sets (full name, and first + last), for the tolerant fallback. */
  tokens: { student: Student; sets: Set<string>[] }[];
  graders: User[];
  pending: Map<string, PendingGrader>;
}

type Reader = Pick<Db, "select">;

function buildContext(db: Reader, courseId: number): Context {
  const roster = db
    .select({ s: students })
    .from(courseStudents)
    .innerJoin(students, eq(students.id, courseStudents.studentId))
    .where(eq(courseStudents.courseId, courseId))
    .all()
    .map((r) => r.s);
  const byCode = new Map<string, Student[]>();
  const byName = new Map<string, Student[]>();
  const push = (m: Map<string, Student[]>, k: string, s: Student) => m.set(k, [...(m.get(k) ?? []), s]);
  for (const s of roster) {
    if (s.code) push(byCode, s.code, s);
    const first = s.firstName ?? s.fullName.split(" ")[0];
    const last = s.lastName ?? s.fullName.split(" ").slice(1).join(" ");
    push(byName, foldName(`${first} ${last}`), s);
    push(byName, foldName(s.fullName), s);
  }
  const tokens = roster.map((s) => ({ student: s, sets: [nameTokens(s.fullName), nameTokens(`${s.firstName ?? ""} ${s.lastName ?? ""}`)] }));
  return { roster, byCode, byName, tokens, graders: db.select().from(users).where(eq(users.active, true)).all(), pending: pendingGradersOf(db, courseId) };
}

/** 6-digit student code from a "Package number" cell (`900001`, `ias0220_900001`, …). */
export function codeOfPackage(cell: string): string | null {
  return detectCodeFromPackageName(cell) ?? (/^\d{6}$/.test(cell.trim()) ? cell.trim() : null);
}

type Found = { student: Student; tolerant: boolean } | "ambiguous" | null;

function findStudent(ctx: Context, row: GradingRow, code: string | null): Found {
  if (code) {
    // a code held only through a submission's package name is untrusted (anyone can name a zip): match by name instead
    const byCode = ctx.byCode.get(code);
    if (byCode?.length === 1 && byCode[0].codeSource !== "package") return { student: byCode[0], tolerant: false };
  }
  const hits = ctx.byName.get(foldName(`${row.firstName} ${row.lastName}`));
  if (!hits) return findTolerant(ctx, `${row.firstName} ${row.lastName}`);
  const unique = [...new Map(hits.map((h) => [h.id, h])).values()];
  return unique.length === 1 ? { student: unique[0], tolerant: false } : "ambiguous";
}

/** S27: only when the exact name finds nobody — same tokens in any order, middle names optional; unique or ambiguous. */
function findTolerant(ctx: Context, name: string): Found {
  const wanted = nameTokens(name);
  if (wanted.size < TOLERANT_MIN_TOKENS) return null;
  const hits = ctx.tokens.filter((t) => t.sets.some((set) => tokensMatch(wanted, set)));
  if (hits.length === 0) return null;
  return hits.length === 1 ? { student: hits[0].student, tolerant: true } : "ambiguous";
}

function matchGrader(ctx: Context, excelName: string): GraderMatch {
  const key = foldName(excelName);
  const name = clipExcelName(excelName);
  const nameKey = foldName(name);
  const pending = nameKey === "" ? undefined : ctx.pending.get(nameKey);
  if (pending && pending.claimedBy !== null) {
    // the name was claimed through an invite: its rows belong to that user, whatever the first-name heuristic says
    const claimer = ctx.graders.find((u) => u.id === pending.claimedBy);
    return claimer ? { excelName, status: "matched", userId: claimer.id, userName: claimer.fullName } : { excelName, status: "unmatched" };
  }
  const hits = ctx.graders.filter(
    (u) =>
      foldName(u.fullName.split(" ")[0]) === key ||
      foldName(u.fullName) === key ||
      foldName(u.username) === key ||
      (u.graderCode !== null && foldName(u.graderCode) === key),
  );
  if (hits.length === 1) return { excelName, status: "matched", userId: hits[0].id, userName: hits[0].fullName };
  if (hits.length > 1) {
    return { excelName, status: "ambiguous", candidates: hits.map((u) => ({ userId: u.id, userName: u.fullName })) };
  }
  if (nameKey === "") return { excelName, status: "unmatched" };
  return { excelName: name, status: "pending", nameKey };
}

/**
 * Dry run: what importing this workbook into a course would change. Read-only; admin only.
 * Grader first names are matched to users; ambiguous or unknown names are reported and never guessed.
 */
export function planImport(db: Db, actor: Actor, courseId: number, wb: GradingWorkbook, opts: Pick<ApplyOptions, "overwriteAllocations"> = {}): ImportPlan {
  assertAdmin(db, actor);
  return computePlan(db, courseId, wb, opts);
}

/** The workbook's grader ends up holding this cell: a new allocation, an unchanged one, or a replaced one (opt-in). */
function holdsCell(a: { action: "add" | "change" | "unchanged" }, opts: Pick<ApplyOptions, "overwriteAllocations">): boolean {
  return a.action !== "change" || opts.overwriteAllocations === true;
}

/** Who holds each of the workbook's codes now, across every course (apply's reclaim looks at all students too). */
function codeHolders(db: Reader, wb: GradingWorkbook): Map<string, Holder> {
  const codes = [...new Set(wb.tasks.flatMap((t) => t.rows.map((r) => codeOfPackage(r.packageNumber))).filter((c): c is string => c !== null))];
  const out = new Map<string, Holder>();
  for (let i = 0; i < codes.length; i += 500) {
    const rows = db
      .select({ id: students.id, fullName: students.fullName, code: students.code, codeSource: students.codeSource })
      .from(students)
      .where(inArray(students.code, codes.slice(i, i + 500)))
      .all();
    for (const h of rows) out.set(h.code!, { id: h.id, fullName: h.fullName, codeSource: h.codeSource });
  }
  return out;
}

type Holder = { id: number; fullName: string; codeSource: Student["codeSource"] };

function computePlan(db: Reader, courseId: number, wb: GradingWorkbook, opts: Pick<ApplyOptions, "overwriteAllocations"> = {}): ImportPlan {
  const ctx = buildContext(db, courseId);
  const holders = codeHolders(db, wb);
  const courseTasks = new Map(
    db.select().from(tasks).where(eq(tasks.courseId, courseId)).all().map((t) => [t.slug, t]),
  );
  const plan: ImportPlan = {
    courseId,
    matchedStudents: 0,
    unmatchedStudents: [],
    tolerantMatches: [],
    unknownTaskSheets: [],
    graderMatches: [],
    codeChanges: [],
    allocationChanges: [],
    markChanges: [],
    pendingGraders: [],
    pendingAllocationChanges: [],
    pendingRetired: 0,
    retirements: [],
    codeReclaims: [],
    overviewMismatches: [],
    warnings: [...wb.warnings],
  };

  const graderCache = new Map<string, GraderMatch>();
  const matched = new Set<number>();
  const codeSeen = new Set<number>();
  const sheetDone = new Map<string, boolean | null>(); // `${folded name}|${slug}` → done
  const overviewDone = new Map<string, boolean | null>(); // same key → the Overview cell
  for (const o of wb.overview) {
    for (const [slug, value] of Object.entries(o.tasks)) overviewDone.set(`${foldName(`${o.firstName} ${o.lastName}`)}|${slug}`, value);
  }

  for (const sheet of wb.tasks) {
    const task = courseTasks.get(sheet.slug);
    if (!task) {
      plan.unknownTaskSheets.push(sheet.sheetName);
      continue;
    }
    // S27d: a task removed from Moodle takes no allocation changes; its marks and codes still import
    const removed = task.removedAt !== null;
    if (removed && sheet.rows.some((r) => r.grader !== "")) {
      plan.warnings.push(`${sheet.sheetName}: the task was removed from Moodle, so its grader assignments were not imported.`);
    }
    sheet.rows.forEach((row, i) => {
      const code = codeOfPackage(row.packageNumber);
      const found = findStudent(ctx, row, code);
      const fullName = `${row.firstName} ${row.lastName}`.trim();
      if (found === null || found === "ambiguous") {
        plan.unmatchedStudents.push({
          sheet: sheet.sheetName,
          row: i + 2,
          name: fullName,
          reason: found === null ? "not_in_course" : "ambiguous",
        });
        return;
      }
      const { student } = found;
      if (found.tolerant) plan.tolerantMatches.push({ sheet: sheet.sheetName, row: i + 2, name: fullName, studentId: student.id, student: student.fullName });
      const ref: StudentRef = { studentId: student.id, name: student.fullName };
      matched.add(student.id);
      sheetDone.set(`${foldName(fullName)}|${sheet.slug}`, row.done);

      if (code && !codeSeen.has(student.id)) {
        codeSeen.add(student.id);
        // the plan may already have taken this student's code away (an earlier row reclaimed it): plan from that state
        const stored = db.select().from(students).where(eq(students.id, student.id)).get()!;
        const lost = stored.code !== null && holders.has(stored.code) && holders.get(stored.code)!.id !== student.id;
        const cur = lost ? { ...stored, code: null, codeSource: null } : stored;
        // same rule as applyStudentCode: an Excel code takes over one another student (any course) holds only through a
        // package name; the holders map follows the plan, so a code planned for one row is blocked for the next
        const other = (c: string) => {
          const h = holders.get(c);
          return h && h.id !== student.id ? h : undefined;
        };
        // a name matched only tolerantly never takes a code from anyone (not even a package-name holder): it may be
        // the wrong person, and the code would then credit their responses-sheet rows to this student
        const blocked = (c: string) => {
          const h = other(c);
          return h !== undefined && (found.tolerant || h.codeSource !== "package");
        };
        const next = previewStudentCode(cur, { excel: code }, blocked);
        if (next.changed) {
          const squatter = next.code && next.code !== cur.code ? other(next.code) : undefined;
          if (squatter && next.code) {
            const outside = !ctx.roster.some((s) => s.id === squatter.id);
            plan.codeReclaims.push({ code: next.code, holder: squatter.fullName, to: student.fullName, outsideCourse: outside });
          }
          plan.codeChanges.push({ student: ref, from: cur.code, to: next.code, source: next.source, conflict: next.conflict, incoming: code });
          if (cur.code && holders.get(cur.code)?.id === student.id) holders.delete(cur.code);
          if (next.code) holders.set(next.code, { id: student.id, fullName: student.fullName, codeSource: next.source });
        }
      }

      if (row.grader !== "" && !removed) {
        let g = graderCache.get(row.grader);
        if (!g) {
          g = matchGrader(ctx, row.grader);
          graderCache.set(row.grader, g);
          plan.graderMatches.push(g);
        }
        if (g.status === "matched") {
          const existing = db
            .select({ graderId: allocations.graderId })
            .from(allocations)
            .where(and(eq(allocations.taskId, task.id), eq(allocations.studentId, student.id)))
            .get();
          const current = existing ? ctx.graders.find((u) => u.id === existing.graderId)?.fullName ?? `user #${existing.graderId}` : null;
          const action = !existing ? "add" : existing.graderId === g.userId ? "unchanged" : "change";
          const retiresPendingRow = unclaimedPendingRow(db, ctx.pending, task.id, student.id);
          plan.allocationChanges.push({ task: task.slug, taskId: task.id, student: ref, action, from: current, to: g.userName, graderId: g.userId, retiresPendingRow });
        }
        if (g.status === "pending") {
          const action = pendingRowAction(db, ctx.pending, task.id, student.id, g.nameKey);
          plan.pendingAllocationChanges.push({ task: task.slug, taskId: task.id, student: ref, excelName: g.excelName, nameKey: g.nameKey, action });
        }
      }

      planMark(db, plan, task, ref, row, overviewDone.get(`${foldName(fullName)}|${sheet.slug}`) ?? null);
    });
  }
  plan.matchedStudents = matched.size;

  for (const g of plan.graderMatches) {
    if (g.status === "ambiguous") plan.warnings.push(`Grader "${g.excelName}" matches several users; allocations for them were not imported`);
    if (g.status === "unmatched") plan.warnings.push(`Grader "${g.excelName}" matches no active user; allocations for them were not imported`);
  }
  plan.pendingGraders = summarisePending(plan.pendingAllocationChanges, ctx.pending);
  const retiring = plan.allocationChanges.filter((a) => a.retiresPendingRow !== null && holdsCell(a, opts));
  plan.pendingRetired = retiring.length;
  const byPair = new Map<string, { excelName: string; userName: string; rows: number }>();
  for (const a of retiring) {
    const k = `${a.retiresPendingRow!.excelName}|${a.graderId}`;
    const e = byPair.get(k) ?? { excelName: a.retiresPendingRow!.excelName, userName: a.to, rows: 0 };
    byPair.set(k, { ...e, rows: e.rows + 1 });
  }
  plan.retirements = [...byPair.values()];
  const fresh = plan.pendingGraders.filter((p) => p.isNew).length;
  if (fresh > MAX_NEW_PENDING_GRADERS) {
    plan.warnings.push(`${fresh} grader names have no account — more than ${MAX_NEW_PENDING_GRADERS}; check the Grader column. Apply is refused.`);
  }
  for (const o of wb.overview) {
    const name = foldName(`${o.firstName} ${o.lastName}`);
    for (const [slug, value] of Object.entries(o.tasks)) {
      if (!sheetDone.has(`${name}|${slug}`)) continue;
      const fromSheet = sheetDone.get(`${name}|${slug}`) ?? null;
      if (value !== null && fromSheet !== null && value !== fromSheet) {
        plan.overviewMismatches.push({ student: `${o.firstName} ${o.lastName}`.trim(), task: slug, overview: value, sheet: fromSheet });
      }
    }
  }
  return plan;
}

/**
 * The row's Done / Comments / HW submitted and the Overview cell. A blank cell is "no opinion" (the real workbook
 * writes `x` when done and leaves the rest empty), so it never overwrites a stored value; only explicit values are
 * compared and written. Manual marks are never touched.
 */
function planMark(db: Reader, plan: ImportPlan, task: { id: number; slug: string }, ref: StudentRef, row: GradingRow, overview: boolean | null): void {
  const comments = row.comments === "" ? null : row.comments;
  const hwSubmitted = row.submitted;
  if (row.done === null && comments === null && hwSubmitted === null && overview === null) return;
  const cur = db
    .select()
    .from(gradingMarks)
    .where(and(eq(gradingMarks.taskId, task.id), eq(gradingMarks.studentId, ref.studentId)))
    .get();
  const done = row.done ?? cur?.done ?? false;
  const same = (stored: unknown, incoming: unknown) => incoming === null || stored === incoming;
  const unchanged = cur
    ? cur.done === done && same(cur.comments, comments) && same(cur.hwSubmitted, hwSubmitted) && same(cur.overviewDone, overview)
    : false;
  let action: ImportPlan["markChanges"][number]["action"];
  if (unchanged) action = "unchanged";
  else if (!cur) action = "add";
  else action = cur.source === "manual" ? "kept_manual" : "update";
  plan.markChanges.push({ task: task.slug, taskId: task.id, student: ref, action, done, comments, hwSubmitted, overviewDone: overview });
}

export interface ApplyOptions {
  /** Replace an existing allocation to a different grader (default: keep the app's allocation). */
  overwriteAllocations?: boolean;
  now?: Date;
  /** The dry run's fingerprint and the uploaded file's sha256: apply refuses (`stale_dry_run`) unless the plan still matches. */
  expected?: { fingerprint: string; fileSha256: string };
}

export interface ApplyResult {
  plan: ImportPlan;
  applied: { codes: number; allocations: number; marks: number; pending: number; retired: number };
}

/** Apply the import in one transaction (recomputing the plan against the current DB). Refuses archived courses. */
export function applyImport(
  db: Db,
  actor: Actor,
  courseId: number,
  wb: GradingWorkbook,
  opts: ApplyOptions = {},
): ApplyResult {
  assertAdmin(db, actor);
  const now = opts.now ?? new Date();
  // immediate: the write lock is taken before the plan is recomputed, so the fingerprint check and the writes see one state
  return db.transaction(
    (tx) => {
      assertCourseWritable(tx, courseId);
      const plan = computePlan(tx, courseId, wb, opts);
      if (opts.expected && importFingerprint(opts.expected.fileSha256, plan, opts.overwriteAllocations ?? false) !== opts.expected.fingerprint) {
        throw new DomainError("stale_dry_run", "The workbook, the Replace choice or the app's data changed since the dry run — run the dry run again.");
      }
      const fresh = plan.pendingGraders.filter((p) => p.isNew).length;
      if (fresh > MAX_NEW_PENDING_GRADERS) {
        throw new DomainError("too_many_pending", `Too many grader names without an account (${fresh}); check the workbook's Grader column.`);
      }
      const applied = { codes: 0, allocations: 0, marks: 0, pending: 0, retired: 0 };

      for (const c of plan.codeChanges) {
        if (applyStudentCode(tx, c.student.studentId, { excel: c.incoming }, { actorId: actor.id, now })) applied.codes += 1;
      }

      for (const a of plan.allocationChanges) {
        const holds = holdsCell(a, opts);
        // the workbook now names a real user for this cell, and they hold it: the old pending row is not history any more
        if (holds && a.retiresPendingRow !== null) {
          tx.delete(pendingAllocations).where(eq(pendingAllocations.id, a.retiresPendingRow.id)).run();
          applied.retired += 1;
        }
        if (a.action === "unchanged" || !holds) continue;
        tx.insert(allocations)
          .values({ taskId: a.taskId, studentId: a.student.studentId, graderId: a.graderId, assignedBy: actor.id, assignedAt: now })
          .onConflictDoUpdate({
            target: [allocations.taskId, allocations.studentId],
            set: { graderId: a.graderId, assignedBy: actor.id, assignedAt: now, overrideConfirmed: false },
          })
          .run();
        applied.allocations += 1;
      }

      for (const m of plan.markChanges) {
        if (m.action === "unchanged" || m.action === "kept_manual") continue;
        const explicit = {
          ...(m.comments === null ? {} : { comments: m.comments }),
          ...(m.hwSubmitted === null ? {} : { hwSubmitted: m.hwSubmitted }),
          ...(m.overviewDone === null ? {} : { overviewDone: m.overviewDone }),
        };
        tx.insert(gradingMarks)
          .values({ taskId: m.taskId, studentId: m.student.studentId, done: m.done, ...explicit, source: "excel", updatedAt: now })
          .onConflictDoUpdate({ target: [gradingMarks.taskId, gradingMarks.studentId], set: { done: m.done, ...explicit, updatedAt: now } })
          .run();
        applied.marks += 1;
      }
      applied.pending = applyPendingHistory(tx, courseId, plan.pendingAllocationChanges, now);

      audit(
        tx,
        { actorId: actor.id, action: "excel.import", target: `course:${courseId}`, meta: { ...applied, unmatched: plan.unmatchedStudents.length, pendingGraders: plan.pendingGraders.length } },
        now,
      );
      return { plan, applied };
    },
    { behavior: "immediate" },
  );
}
