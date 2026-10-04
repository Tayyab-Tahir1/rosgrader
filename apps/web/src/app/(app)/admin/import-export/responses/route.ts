import { and, eq } from "drizzle-orm";
import { actorOf } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { tasks } from "@/lib/db/schema";
import { parseResponsesSheet, ResponsesSheetError } from "@/lib/history/responses/parse";
import { applyResponses, planResponses, responsesFingerprint, UPLOAD_REF } from "@/lib/history/responses/plan";
import type { ResponsesImportSummary } from "@/lib/history/responses/summary";
import { MAX_XLSX_BYTES, readResponsesWorkbook } from "@/lib/history/responses/xlsx";
import { adminFromRequest } from "../../../_lib/admin-route";
import { BodyTooLarge, readCappedForm } from "../../../_lib/capped-form";
import { currentCourse } from "../../../_lib/context";

const noStore = { "cache-control": "no-store" };
const FINGERPRINT = /^[a-f0-9]{64}$/;

const fail = (error: string, status: number) => Response.json({ error }, { status, headers: noStore });
/** The whole multipart body may carry the file plus a few small fields. */
const MAX_BODY_BYTES = MAX_XLSX_BYTES + 64 * 1024;

/**
 * Import a Google Forms responses sheet downloaded as .xlsx into a task of the current course, as history (S26 upload
 * path; the linked-sheet sync is the main path). `mode=dry-run` returns the plan's counts and fingerprint; `mode=apply`
 * writes only with that fingerprint when the recomputed plan still matches (else 409).
 */
export async function POST(request: Request): Promise<Response> {
  const auth = await adminFromRequest(request);
  if ("response" in auth) return auth.response;
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return fail("The file is larger than 10 MB", 413);
  const course = await currentCourse();
  if (!course) return fail("Add a course first", 400);
  let form: FormData;
  try {
    form = await readCappedForm(request, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLarge) return fail("The file is larger than 10 MB", 413);
    return fail("Upload an .xlsx file", 400);
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return fail("Choose an .xlsx file", 400);
  if (file.size > MAX_XLSX_BYTES) return fail("The file is larger than 10 MB", 413);
  const taskId = Number(form.get("taskId"));
  const db = getDb();
  const task = Number.isSafeInteger(taskId) && taskId > 0 ? db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.id, taskId), eq(tasks.courseId, course.id))).get() : undefined;
  if (!task) return fail("Choose a task of the current course", 400);
  const mode = form.get("mode") === "apply" ? "apply" : "dry-run";
  const fingerprint = form.get("fingerprint");
  if (mode === "apply" && (typeof fingerprint !== "string" || !FINGERPRINT.test(fingerprint))) return fail("Run the dry run before applying", 409);
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = parseResponsesSheet(await readResponsesWorkbook(bytes));
    // every upload into a task replaces that task's earlier uploads (never the linked sheet's rows)
    const source = { kind: "upload" as const, ref: UPLOAD_REF };
    const actor = actorOf(auth.admin);
    if (mode === "apply") {
      const { plan, applied } = applyResponses(db, actor, task.id, parsed, source, { fingerprint: fingerprint as string });
      return Response.json({ mode, counts: plan.counts, samples: plan.samples, unmatchedEmails: plan.unmatchedEmails, warnings: plan.warnings, applied } satisfies ResponsesImportSummary, { headers: noStore });
    }
    const plan = planResponses(db, actor, task.id, parsed, source);
    return Response.json(
      { mode, counts: plan.counts, samples: plan.samples, unmatchedEmails: plan.unmatchedEmails, warnings: plan.warnings, fingerprint: responsesFingerprint(plan) } satisfies ResponsesImportSummary,
      { headers: noStore },
    );
  } catch (error) {
    if (error instanceof DomainError && error.code === "stale_dry_run") return fail(error.message, 409);
    if (error instanceof ResponsesSheetError || error instanceof DomainError || error instanceof AccessDeniedError) return fail(error.message, 400);
    if (error instanceof Error && error.name === "SqliteError") {
      console.error("responses import: database error", error);
      return fail("The database is busy — try again in a moment", 503);
    }
    console.error("responses import: unexpected error", error);
    return fail("Could not read the file", 400);
  }
}
