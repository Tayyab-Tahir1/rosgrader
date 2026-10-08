import { and, eq, ne } from "drizzle-orm";
import { assertStudentAccess } from "@/lib/allocation/access";
import { type Actor, AccessDeniedError, DomainError } from "@/lib/auth/types";
import { autoAnswersFor, normKey } from "@/lib/checker-client/auto-answers";
import type { Db } from "@/lib/db/db";
import { courseStudents, rubricVersions, type Student, students, tasks, users } from "@/lib/db/schema";
import { cachedSubmission, currentAnalysis } from "@/lib/grades/analysis";
import { sheetUnits } from "@/lib/grades/save";
import { listSubmission, readSubmissionEntry } from "@/lib/grades/submission-view";
import { type Rubric, rubricSchema, unitsOf } from "@/lib/rubrics/model";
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
  /** The analysis whose evidence is sent: an AI run is kept for it (lib/ai/runs). */
  analysisRunId: number;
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
 * Everything an AI run may use for a student: the rubric rows with options — first those that "need you" (no usable
 * checker answer), then (S40) the checker's single answers, least confident first, each with that answer so the AI can
 * confirm or correct it — the checker's evidence for them, a few size-capped source excerpts around that evidence,
 * screenshots, and the identities to redact. Same access rule as the review page: the holder of the student, or an
 * admin.
 */
export async function gatherReviewMaterial(db: Db, dataDir: string, actor: Actor, taskId: number, studentId: number): Promise<ReviewMaterial> {
  const access = assertStudentAccess(db, actor, taskId, studentId);
  if (access.via === "history") throw new AccessDeniedError("This student is no longer allocated to you");
  const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();
  const student = db.select().from(students).where(eq(students.id, studentId)).get();
  const versionId = getTaskRubricVersionId(db, taskId);
  if (!task || !student || !versionId) throw new DomainError("no_sheet", "No grading sheet is assigned to this task yet.");
  const analysis = currentAnalysis(db, taskId, studentId);
  if (analysis.state !== "done") throw new DomainError("not_analysed", "Run the analysis first — the suggestions are based on its evidence.");
  const rubric: Rubric = rubricSchema.parse(db.select().from(rubricVersions).where(eq(rubricVersions.id, versionId)).get()?.content);
  const units = unitsOf(rubric);
  const auto = autoAnswersFor(analysis.report, sheetUnits(units)).byKey;
  const checks = new Map(analysis.report.checks.map((c) => [c.id, c]));
  const reportRows = new Map(analysis.report.rubric.map((r) => [normKey(r.row_key_norm || r.row_key), r]));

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
    rows.push({ key: u.key, keyNorm: u.keyNorm, title: u.title, row: u.row, options: u.options.map((o) => o.label), hint: reportRow?.explanation || auto[u.key]?.hint, evidence, ...(checker ? { checker } : {}) });
    keyByRowId[normKey(u.keyNorm || u.key)] = { key: u.key, title: u.row ? `${u.title} — ${u.row}` : u.title };
  }
  const notes = asked.leftOut ? [`${asked.leftOut} row${asked.leftOut === 1 ? "" : "s"} not asked (limit of ${rows.length})`] : [];

  const files: AiFile[] = [];
  const screenshots: AiScreenshot[] = [];
  const cached = await cachedSubmission(db, dataDir, taskId, studentId);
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
  return { taskTitle: task.title, rows, files, screenshots, ctx, keyByRowId, analysisRunId: analysis.runId, notes };
}
