import { actorOf } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { fileSha256, importFingerprint } from "@/lib/excel/fingerprint";
import { importGradingWorkbook } from "@/lib/excel/import";
import { applyImport, planImport } from "@/lib/excel/plan";
import { summarise } from "@/lib/excel/summary";
import { adminFromRequest } from "../../../_lib/admin-route";
import { BodyTooLarge, readCappedForm } from "../../../_lib/capped-form";
import { currentCourse } from "../../../_lib/context";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_BODY_BYTES = MAX_BYTES + 64 * 1024;
const noStore = { "cache-control": "no-store" };
const FINGERPRINT = /^[a-f0-9]{64}$/;

export type { ImportSummary } from "@/lib/excel/summary";

/**
 * Import the grading workbook for the current course: `mode=dry-run` shows the diff and returns its fingerprint,
 * `mode=apply` writes it only when sent that fingerprint and the recomputed plan still matches (else 409).
 */
export async function POST(request: Request): Promise<Response> {
  const auth = await adminFromRequest(request);
  if ("response" in auth) return auth.response;
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return Response.json({ error: "The workbook is larger than 10 MB" }, { status: 413, headers: noStore });
  const course = await currentCourse();
  if (!course) return Response.json({ error: "Add a course first" }, { status: 400, headers: noStore });
  let form: FormData;
  try {
    form = await readCappedForm(request, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLarge) return Response.json({ error: "The workbook is larger than 10 MB" }, { status: 413, headers: noStore });
    return Response.json({ error: "Upload an .xlsx file" }, { status: 400, headers: noStore });
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ error: "Choose an .xlsx file" }, { status: 400, headers: noStore });
  if (file.size > MAX_BYTES) return Response.json({ error: "The workbook is larger than 10 MB" }, { status: 413, headers: noStore });
  if (Number(form.get("courseId")) !== course.id) {
    return Response.json({ error: "The current course changed in another tab — reload this page and run the dry run again" }, { status: 409, headers: noStore });
  }
  const mode = form.get("mode") === "apply" ? "apply" : "dry-run";
  const overwriteAllocations = form.get("overwrite") === "on";
  // a missing dryRunOverwrite means the dry run was made with Replace off
  if (mode === "apply" && (form.get("dryRunOverwrite") === "on") !== overwriteAllocations) {
    return Response.json({ error: "“Replace app allocations” changed since the dry run — run the dry run again" }, { status: 409, headers: noStore });
  }
  const fingerprint = form.get("fingerprint");
  if (mode === "apply" && (typeof fingerprint !== "string" || !FINGERPRINT.test(fingerprint))) {
    return Response.json({ error: "Run the dry run before applying" }, { status: 409, headers: noStore });
  }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const wb = await importGradingWorkbook(bytes);
    const db = getDb();
    const actor = actorOf(auth.admin);
    if (mode === "apply") {
      const expected = { fingerprint: fingerprint as string, fileSha256: fileSha256(bytes) };
      const result = applyImport(db, actor, course.id, wb, { overwriteAllocations, expected });
      return Response.json(summarise(result.plan, mode, result.applied), { headers: noStore });
    }
    const plan = planImport(db, actor, course.id, wb, { overwriteAllocations });
    return Response.json({ ...summarise(plan, mode), fingerprint: importFingerprint(fileSha256(bytes), plan, overwriteAllocations) }, { headers: noStore });
  } catch (error) {
    if (error instanceof DomainError && error.code === "stale_dry_run") return Response.json({ error: error.message }, { status: 409, headers: noStore });
    if (error instanceof DomainError || error instanceof AccessDeniedError) return Response.json({ error: error.message }, { status: 400, headers: noStore });
    // a database failure is not the workbook's fault, and its text is internal: log it, answer generically
    if (error instanceof Error && error.name === "SqliteError") {
      console.error("xlsx import: database error", error);
      return Response.json({ error: "The database is busy — try again in a moment" }, { status: 503, headers: noStore });
    }
    return Response.json({ error: `Could not read the workbook: ${error instanceof Error ? error.message : "unknown error"}` }, { status: 400, headers: noStore });
  }
}
