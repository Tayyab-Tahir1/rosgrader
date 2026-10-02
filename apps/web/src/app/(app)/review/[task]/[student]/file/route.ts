import { assertStudentAccess } from "@/lib/allocation/access";
import { assertRotationConfirmedToView } from "@/lib/allocation/drops";
import { actorOf } from "@/lib/auth/server";
import { dataDir, getDb } from "@/lib/db/db";
import { viewableSubmission } from "@/lib/grades/analysis";
import { readSubmissionEntry } from "@/lib/grades/submission-view";
import { errorResponse, userFromRequest } from "../../../../_lib/admin-route";

/**
 * One file of the student's cached submission, for the code / image viewer. Same access rule as the review page.
 * Served with a sandboxing CSP and nosniff; only real images are inline, other binaries download.
 */
export async function GET(request: Request, ctx: RouteContext<"/review/[task]/[student]/file">): Promise<Response> {
  const auth = await userFromRequest();
  if ("response" in auth) return auth.response;
  const { task, student } = await ctx.params;
  const taskId = Number(task);
  const studentId = Number(student);
  const entry = new URL(request.url).searchParams.get("path") ?? "";
  try {
    const access = assertStudentAccess(getDb(), actorOf(auth.user), taskId, studentId);
    assertRotationConfirmedToView(getDb(), access, taskId, studentId);
    const view = await viewableSubmission(getDb(), dataDir(), taskId, studentId);
    if (!view) return Response.json({ error: "Open the student first — the files are not downloaded yet" }, { status: 404 });
    const file = await readSubmissionEntry(view.source, entry);
    const name = entry.split("/").pop() ?? "file";
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        "content-type": file.mime,
        "content-disposition": `${file.kind === "binary" ? "attachment" : "inline"}; filename="${name.replace(/[^\w.-]+/g, "_")}"`,
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
