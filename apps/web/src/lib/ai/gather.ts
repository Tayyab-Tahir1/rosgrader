import { createHash } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { assertStudentAccess } from "@/lib/allocation/access";
import { type Actor, AccessDeniedError, DomainError } from "@/lib/auth/types";
import { autoAnswersFor, normKey } from "@/lib/checker-client/auto-answers";
import type { Db } from "@/lib/db/db";
import { courseStudents, rubricVersions, type Student, students, tasks, users } from "@/lib/db/schema";
import { cachedSubmission, currentAnalysis } from "@/lib/grades/analysis";
import { sheetUnits } from "@/lib/grades/save";
import { listSubmission, readSubmissionEntry } from "@/lib/grades/submission-view";
import { referenceTextsForTask } from "@/lib/reference/store";
import { type Item, type Rubric, rubricSchema, type Unit, unitsOf } from "@/lib/rubrics/model";
import { getTaskRubricVersionId } from "@/lib/rubrics/repo";
import { rowsToAsk } from "./ask-rows";
import type { AiFile, AiRow, AiScreenshot } from "./prompt";
import type { RedactionContext } from "./redact";

export interface ReviewMaterial {
  taskTitle: string;
  rows: AiRow[];
  files: AiFile[];
  screenshots: AiScreenshot[];
  ctx: RedactionContext;
  /** unit key by row id, to hand suggestions back to the sheet. */
  keyByRowId: Record<string, { key: string; title: string }>;
  /** The analysis whose evidence is sent (0: a task without checks, run on the files alone). */
  analysisRunId: number;
  /** What the run is made from (`aiRunVersion`): an AI run is kept for it (lib/ai/runs). */
  version: string;
  /** S41: the grading form's instructions for the rows asked, and the teacher's reference solution for the task. */
  instructions: string[];
  reference: AiFile[];
  /** What was left out ("4 rows not asked (limit)"). */
  notes: string[];
}

const MAX_FILES = 8;
const FILE_READ_BYTES = 40_000;
const SHOT_BYTES = 1_500_000;
const MAX_SHOTS = 3;
const SOURCE_FILE = /\.(py|xml|urdf|xacro|launch|yaml|yml|cfg|txt|md|sdf|mjcf)$/i;

const identityOf = (s: Pick<Student, "fullName" | "firstName" | "lastName" | "email" | "code" | "moodleUserId">) => ({
  fullName: s.fullName,
  firstName: s.firstName,
  lastName: s.lastName,
  email: s.email,
  code: s.code,
  moodleUserId: s.moodleUserId,
});

/**
 * Who must not appear in what is sent: the student, the grader, and **everyone else enrolled in the course** (a
 * submission can carry a teammate's or a source's name, code or email).
 */
export function redactionContext(db: Db, student: Student, graderUserId: number, courseId: number | null): RedactionContext {
  const grader = db.select().from(users).where(eq(users.id, graderUserId)).get()!;
  const others =
    courseId === null
      ? []
      : db
          .select({ s: students })
          .from(courseStudents)
          .innerJoin(students, eq(students.id, courseStudents.studentId))
          .where(and(eq(courseStudents.courseId, courseId), ne(students.id, student.id)))
          .all()
          .map((r) => identityOf(r.s));
  return {
    student: identityOf(student),
    grader: { fullName: grader.fullName, email: grader.email, code: grader.graderCode, moodleUserId: grader.moodleUserId, username: grader.username },
    others,
  };
}

/**
 * The grading form's own instructions for the rows asked (S41): the form's introduction, then each section that holds
 * one of them — its title and text, and its text blocks — in sheet order. Teacher text; redacted when the prompt is
 * built.
 */
export function sheetInstructions(rubric: Rubric, asked: readonly Pick<Unit, "sectionId">[]): string[] {
  const sections = new Set(asked.map((u) => u.sectionId));
  const out: string[] = [];
  if (rubric.description.trim()) out.push(rubric.description.trim());
  for (const s of rubric.sections) {
    if (!sections.has(s.id)) continue;
    const blocks = s.items.filter((i) => i.type === "text_block").map((i) => [i.title, i.description].filter(Boolean).join("\n"));
    const text = [s.title, s.description, ...blocks].map((t) => t?.trim()).filter(Boolean).join("\n");
    if (text) out.push(text);
  }
  return out;
}

/**
 * Everything an AI run may use for a student: the rubric rows with options — first those that "need you" (no usable
 * checker answer), then (S40) the checker's single answers, least confident first, each with that answer so the AI can
 * confirm or correct it — the checker's evidence for them, the grading form's instructions and each question's help
 * text (S41), the teacher's reference solution for the task (S41), a few size-capped source excerpts, screenshots, and
 * the identities to redact. A task without checks (no spec) is run on the files alone once they are here. Same access
 * rule as the review page: the holder of the student, or an admin.
 */
/**
 * What an AI run is made from, as one string: its source — `analysis:<run id>`, or `files:<submission version>` on a
 * task without checks — plus the task's grading sheet version and its reference files. A change to any of them makes
 * a kept run stale, so the next open asks again (lib/ai/runs).
 */
export function aiRunVersion(db: Pick<Db, "select">, taskId: number, source: string, reference: readonly { path: string; text: string }[] = referenceTextsForTask(db, taskId)): string {
  const sheet = getTaskRubricVersionId(db, taskId) ?? 0;
  const ref = reference.length ? createHash("sha256").update(JSON.stringify(reference)).digest("hex").slice(0, 16) : "none";
  return `${source};sheet:${sheet};ref:${ref}`;
}

export async function gatherReviewMaterial(db: Db, dataDir: string, actor: Actor, taskId: number, studentId: number): Promise<ReviewMaterial> {
  const access = assertStudentAccess(db, actor, taskId, studentId);
  if (access.via === "history") throw new AccessDeniedError("This student is no longer allocated to you");
  const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();
  const student = db.select().from(students).where(eq(students.id, studentId)).get();
  const versionId = getTaskRubricVersionId(db, taskId);
  if (!task || !student || !versionId) throw new DomainError("no_sheet", "No grading sheet is assigned to this task yet.");
  const analysis = currentAnalysis(db, taskId, studentId);
  const cached = await cachedSubmission(db, dataDir, taskId, studentId);
  let source: string;
  if (analysis.state === "done") source = `analysis:${analysis.runId}`;
  else if (task.specId) throw new DomainError("not_analysed", "Run the analysis first — the AI check uses its evidence.");
  else if (cached) source = `files:${cached.version}`;
  else throw new DomainError("no_files", "The submission's files aren't here yet — the AI check starts once they are.");
  const report = analysis.state === "done" ? analysis.report : null;
  const rubric: Rubric = rubricSchema.parse(db.select().from(rubricVersions).where(eq(rubricVersions.id, versionId)).get()?.content);
  const units = unitsOf(rubric);
  const itemById = new Map<string, Item>(rubric.sections.flatMap((s) => s.items.map((i) => [i.id, i] as const)));
  const auto = report ? autoAnswersFor(report, sheetUnits(units)).byKey : {};
  const checks = new Map((report?.checks ?? []).map((c) => [c.id, c]));
  const reportRows = new Map((report?.rubric ?? []).map((r) => [normKey(r.row_key_norm || r.row_key), r]));

  const rows: AiRow[] = [];
  const keyByRowId: ReviewMaterial["keyByRowId"] = {};
  const evidencePaths: { path: string; line: number | null }[] = [];
  const asked = rowsToAsk(units, auto);
  for (const { unit: u, checker } of asked.rows) {
    const reportRow = reportRows.get(normKey(u.keyNorm || u.key));
    const rowChecks = (reportRow?.check_ids ?? []).map((id) => checks.get(id)).filter((c): c is NonNullable<typeof c> => c !== undefined);
    const evidence: string[] = [];
    for (const c of rowChecks) {
      if (c.summary || c.title) evidence.push(`${c.status}: ${c.summary || c.title}`);
      for (const e of c.evidence.slice(0, 2)) {
        evidence.push(`${e.path}${e.line ? `:${e.line}` : ""}${e.excerpt ? ` — ${e.excerpt}` : ""}`);
        evidencePaths.push({ path: e.path, line: e.line ?? null });
      }
    }
    const help = itemById.get(u.itemId)?.description?.trim();
    rows.push({ key: u.key, keyNorm: u.keyNorm, title: u.title, row: u.row, options: u.options.map((o) => o.label), hint: reportRow?.explanation || auto[u.key]?.hint, evidence, ...(help ? { help } : {}), ...(checker ? { checker } : {}) });
    keyByRowId[normKey(u.keyNorm || u.key)] = { key: u.key, title: u.row ? `${u.title} — ${u.row}` : u.title };
  }
  const notes = asked.leftOut ? [`${asked.leftOut} row${asked.leftOut === 1 ? "" : "s"} not asked (limit of ${rows.length})`] : [];

  const files: AiFile[] = [];
  const screenshots: AiScreenshot[] = [];
  if (cached) {
    try {
      const tree = await listSubmission(cached);
      // evidence files first, then the other small source files; at most MAX_FILES, each read capped
      const order = [...new Set([...evidencePaths.map((e) => e.path), ...tree.filter((t) => t.kind === "text" && SOURCE_FILE.test(t.path)).map((t) => t.path)])];
      for (const p of order) {
        if (files.length >= MAX_FILES) break;
        const entry = tree.find((t) => t.path === p || t.path.endsWith(`/${p}`));
        if (!entry || entry.kind !== "text") continue;
        try {
          const read = await readSubmissionEntry(cached, entry.path, FILE_READ_BYTES);
          files.push({ path: entry.path, text: new TextDecoder().decode(read.bytes) });
        } catch {
          // a file that's too large or unreadable is simply left out
        }
      }
      for (const t of tree.filter((x) => x.kind === "image")) {
        if (screenshots.length >= MAX_SHOTS) break;
        try {
          const read = await readSubmissionEntry(cached, t.path, SHOT_BYTES);
          if (read.kind === "image") screenshots.push({ name: t.path, mime: read.mime, base64: Buffer.from(read.bytes).toString("base64") });
        } catch {
          // skip
        }
      }
    } catch {
      // an unreadable archive: the suggestions rely on the checker's evidence alone
    }
  }

  const ctx = redactionContext(db, student, access.user.id, task.courseId);
  const instructions = sheetInstructions(rubric, asked.rows.map((r) => r.unit));
  const reference = referenceTextsForTask(db, taskId);
  const version = aiRunVersion(db, taskId, source, reference);
  return { taskTitle: task.title, rows, files, screenshots, ctx, keyByRowId, analysisRunId: analysis.state === "done" ? analysis.runId : 0, version, notes, instructions, reference };
}
