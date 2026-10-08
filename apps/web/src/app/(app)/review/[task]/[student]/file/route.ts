import { createHash } from "node:crypto";
import { assertStudentAccess } from "@/lib/allocation/access";
import { assertRotationConfirmedToView } from "@/lib/allocation/drops";
import { actorOf } from "@/lib/auth/server";
import { dataDir, getDb } from "@/lib/db/db";
import { viewableSubmission } from "@/lib/grades/analysis";
import { isPreviewWidth, previewImage } from "@/lib/grades/image-preview";
import { readSubmissionEntry } from "@/lib/grades/submission-view";
import { errorResponse, userFromRequest } from "../../../../_lib/admin-route";

/**
 * Ten minutes without asking: a submission version's files don't change and the URL carries the version, but a
 * grader who loses access should stop seeing them soon. After that the ETag makes the check a 304.
 */
const VERSIONED_MAX_AGE = 600;

/**
 * One file of the student's cached submission, for the code / image viewer. Same access rule as the review page.
 * Served with a sandboxing CSP and nosniff; only real images are inline, other binaries download.
 *
 * S36: `v` (the submission version the page was built with) lets the browser keep the file — the page asks again
 * with a new `v` after a resubmission; without it, the ETag still saves the download. `w` asks for a smaller WebP
 * preview of an image (one of PREVIEW_WIDTHS).
 */
export async function GET(request: Request, ctx: RouteContext<"/review/[task]/[student]/file">): Promise<Response> {
  const auth = await userFromRequest();
  if ("response" in auth) return auth.response;
  const { task, student } = await ctx.params;
  const taskId = Number(task);
  const studentId = Number(student);
  const params = new URL(request.url).searchParams;
  const entry = params.get("path") ?? "";
  const w = params.has("w") ? Number(params.get("w")) : null;
  if (w !== null && !isPreviewWidth(w)) return Response.json({ error: "Unknown preview width" }, { status: 400 });
  try {
    const access = assertStudentAccess(getDb(), actorOf(auth.user), taskId, studentId);
    assertRotationConfirmedToView(getDb(), access, taskId, studentId);
    const view = await viewableSubmission(getDb(), dataDir(), taskId, studentId);
    if (!view) return Response.json({ error: "Open the student first — the files are not downloaded yet" }, { status: 404 });
    // the version hashes file metadata, not bytes: task and student make the key one submission's own
    const key = `${taskId}\0${studentId}\0${view.version}\0${entry}`;
    const etag = `"${createHash("sha256").update(`${key}\0${w ?? ""}`).digest("base64url").slice(0, 27)}"`;
    const caching = {
      etag,
      // private: per-user access; a matching version may be kept a while, anything else is checked again each time
      "cache-control": params.get("v") === view.version ? `private, max-age=${VERSIONED_MAX_AGE}` : "private, no-cache",
    };
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: caching });
    const file = await readSubmissionEntry(view.source, entry);
    const body = w !== null && file.kind === "image" ? await previewImage(key, file.bytes, file.mime, w) : file;
    const base = (entry.split("/").pop() ?? "file").replace(/[^\w.-]+/g, "_");
    const name = body.mime === "image/webp" && file.mime !== "image/webp" ? base.replace(/\.\w+$/, "") + ".webp" : base;
    return new Response(new Uint8Array(body.bytes), {
      headers: {
        "content-type": body.mime,
        "content-disposition": `${file.kind === "binary" ? "attachment" : "inline"}; filename="${name}"`,
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        ...caching,
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
