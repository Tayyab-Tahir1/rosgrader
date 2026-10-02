import { actorOf } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { importGradingWorkbook } from "@/lib/excel/import";
import { applyImport, type ImportPlan, planImport } from "@/lib/excel/plan";
import { adminFromRequest } from "../../../_lib/admin-route";
import { currentCourse } from "../../../_lib/context";

const MAX_BYTES = 10 * 1024 * 1024;
const noStore = { "cache-control": "no-store" };

export interface ImportSummary {
  mode: "dry-run" | "apply";
  applied?: { codes: number; allocations: number; marks: number; pending: number };
  matchedStudents: number;
  unmatched: ImportPlan["unmatchedStudents"];
  unknownTaskSheets: string[];
  graders: ImportPlan["graderMatches"];
  codes: { student: string; from: string | null; to: string | null; conflict: string | null }[];
  allocations: { task: string; student: string; action: string; from: string | null; to: string }[];
  marks: { task: string; student: string; action: string; done: boolean; comments: string | null; hwSubmitted: boolean | null; overviewDone: boolean | null }[];
  /** Graders without an account whose rows are kept for them ("Kept for Dimitris until they join (…)"). */
  pending: ImportPlan["pendingGraders"];
  overviewMismatches: ImportPlan["overviewMismatches"];
  warnings: string[];
}

function summarise(plan: ImportPlan, mode: ImportSummary["mode"]): ImportSummary {
  return {
    mode,
    matchedStudents: plan.matchedStudents,
    unmatched: plan.unmatchedStudents,
    unknownTaskSheets: plan.unknownTaskSheets,
    graders: plan.graderMatches,
    codes: plan.codeChanges.map((c) => ({ student: c.student.name, from: c.from, to: c.to, conflict: c.conflict })),
    allocations: plan.allocationChanges.filter((a) => a.action !== "unchanged").map((a) => ({ task: a.task, student: a.student.name, action: a.action, from: a.from, to: a.to })),
    marks: plan.markChanges
      .filter((m) => m.action !== "unchanged")
      .map((m) => ({ task: m.task, student: m.student.name, action: m.action, done: m.done, comments: m.comments, hwSubmitted: m.hwSubmitted, overviewDone: m.overviewDone })),
    pending: plan.pendingGraders,
    overviewMismatches: plan.overviewMismatches,
    warnings: plan.warnings,
  };
}

/** Import the grading workbook for the current course: `mode=dry-run` shows the diff, `mode=apply` writes it. */
export async function POST(request: Request): Promise<Response> {
  const auth = await adminFromRequest(request);
  if ("response" in auth) return auth.response;
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES + 64 * 1024) return Response.json({ error: "The workbook is larger than 10 MB" }, { status: 413, headers: noStore });
  const course = await currentCourse();
  if (!course) return Response.json({ error: "Add a course first" }, { status: 400, headers: noStore });
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "Upload an .xlsx file" }, { status: 400, headers: noStore });
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ error: "Choose an .xlsx file" }, { status: 400, headers: noStore });
  if (file.size > MAX_BYTES) return Response.json({ error: "The workbook is larger than 10 MB" }, { status: 413, headers: noStore });
  if (Number(form.get("courseId")) !== course.id) {
    return Response.json({ error: "The current course changed in another tab — reload this page and run the dry run again" }, { status: 409, headers: noStore });
  }
  const mode = form.get("mode") === "apply" ? "apply" : "dry-run";
  try {
    const wb = await importGradingWorkbook(new Uint8Array(await file.arrayBuffer()));
    const db = getDb();
    const actor = actorOf(auth.admin);
    if (mode === "apply") {
      const result = applyImport(db, actor, course.id, wb, { overwriteAllocations: form.get("overwrite") === "on" });
      return Response.json({ ...summarise(result.plan, mode), applied: result.applied }, { headers: noStore });
    }
    return Response.json(summarise(planImport(db, actor, course.id, wb), mode), { headers: noStore });
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return Response.json({ error: error.message }, { status: 400, headers: noStore });
    return Response.json({ error: `Could not read the workbook: ${error instanceof Error ? error.message : "unknown error"}` }, { status: 400, headers: noStore });
  }
}
