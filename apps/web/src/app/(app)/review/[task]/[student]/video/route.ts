import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { assertStudentAccess } from "@/lib/allocation/access";
import { assertRotationConfirmedToView } from "@/lib/allocation/drops";
import { actorOf } from "@/lib/auth/server";
import { dataDir, getDb } from "@/lib/db/db";
import { ensurePlayable, mediaTools, playableState, videoOriginal } from "@/lib/files/video-convert";
import { viewableSubmission } from "@/lib/grades/analysis";
import { kindOf, locateSubmissionEntry } from "@/lib/grades/submission-view";
import { fileResponse } from "@/lib/media/http";
import { videoMime } from "@/lib/media/video-types";
import type { User } from "@/lib/db/schema";
import { errorResponse, userFromMutation, userFromRequest } from "../../../../_lib/admin-route";

/** As the file route: a matching version may be kept ten minutes, then the ETag makes the check a 304. */
const VERSIONED_MAX_AGE = 600;
const noStore = { "cache-control": "no-store" };

type Ctx = RouteContext<"/review/[task]/[student]/video">;

/** The requested video of the student's cached submission, after the file route's access checks. */
async function locate(user: User, ctx: Ctx, entry: string) {
  const { task, student } = await ctx.params;
  const taskId = Number(task);
  const studentId = Number(student);
  const access = assertStudentAccess(getDb(), actorOf(user), taskId, studentId);
  assertRotationConfirmedToView(getDb(), access, taskId, studentId);
  const view = await viewableSubmission(getDb(), dataDir(), taskId, studentId);
  if (!view) return null;
  return { at: await locateSubmissionEntry(view.source, entry), key: `${taskId}\0${studentId}\0${view.version}\0${entry}`, version: view.version };
}

const notCached = () => Response.json({ error: "Open the student first — the files are not downloaded yet" }, { status: 404, headers: noStore });

/**
 * One video of the student's cached submission for the Media tab (S47), same access rule as the file route: the
 * student's own file (`as=original`, the default) or its playable MP4 copy once made (`as=play`), with byte ranges
 * so the player can seek.
 */
export async function GET(request: Request, ctx: Ctx): Promise<Response> {
  const auth = await userFromRequest();
  if ("response" in auth) return auth.response;
  const params = new URL(request.url).searchParams;
  const entry = params.get("path") ?? "";
  const as = params.get("as") ?? "original";
  if (as !== "original" && as !== "play") return Response.json({ error: "Unknown video request" }, { status: 400 });
  if (kindOf(entry) !== "video") return Response.json({ error: "Not a video" }, { status: 400 });
  try {
    const found = await locate(auth.user, ctx, entry);
    if (!found) return notCached();
    let file: string;
    if (as === "play") {
      const known = await playableState(found.at);
      if (known?.state !== "ready") return Response.json({ error: "The playable copy is not ready yet" }, { status: 404, headers: noStore });
      file = known.path;
    } else {
      file = await videoOriginal(found.at, dataDir());
    }
    const etag = `"${createHash("sha256").update(`${found.key}\0${as}`).digest("base64url").slice(0, 27)}"`;
    const base = (entry.split("/").pop() ?? "video").replace(/[^\w.-]+/g, "_");
    const headers = new Headers({
      "content-type": as === "play" ? "video/mp4" : videoMime(entry),
      "content-disposition": `inline; filename="${as === "play" ? base.replace(/\.\w+$/, "") + ".mp4" : base}"`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "same-origin",
      // private: per-user access; a matching version may be kept a while, anything else is checked again each time
      "cache-control": params.get("v") === found.version ? `private, max-age=${VERSIONED_MAX_AGE}` : "private, no-cache",
    });
    return fileResponse(request, file, (await stat(file)).size, headers, etag);
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * The playable copy's state, starting the conversion when ffmpeg is installed: ready, converting, failed (with the
 * reason) or unavailable. A POST from the page itself, since it may start work on the server.
 */
export async function POST(request: Request, ctx: Ctx): Promise<Response> {
  const auth = await userFromMutation(request);
  if ("response" in auth) return auth.response;
  const entry = new URL(request.url).searchParams.get("path") ?? "";
  if (kindOf(entry) !== "video") return Response.json({ error: "Not a video" }, { status: 400 });
  try {
    const found = await locate(auth.user, ctx, entry);
    if (!found) return notCached();
    const playable = await ensurePlayable(found.at, { dataDir: dataDir(), tools: mediaTools() });
    return Response.json(playable.state === "ready" ? { state: "ready" } : playable, { headers: noStore });
  } catch (error) {
    return errorResponse(error);
  }
}
