import { readFile } from "node:fs/promises";
import { actorOf } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { dataDir, getDb } from "@/lib/db/db";
import { readableMeetingFile } from "@/lib/meetings/access";
import { meetingFilePath } from "@/lib/meetings/files";
import { errorResponse, userFromRequest } from "../../../../_lib/admin-route";
import { currentCourse } from "../../../../_lib/context";
import { idParam } from "../../../route-helpers";

/** A file name safe inside a quoted header value; the full name goes in filename* (RFC 5987). */
function disposition(kind: "inline" | "attachment", name: string): string {
  const ascii = name.replace(/[^\w.\- ]+/g, "_").slice(-100) || "attachment";
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * A meeting attachment, for staff who may see the student's meetings. The type was checked from the bytes on
 * upload (PNG, JPEG, WebP or PDF) and is sent with nosniff. Only raster images open in the browser; PDFs and
 * `?download=1` are saved instead. (The proxy puts the app's own CSP on every response.)
 */
export async function GET(request: Request, ctx: RouteContext<"/meetings/[student]/files/[file]">): Promise<Response> {
  const auth = await userFromRequest();
  if ("response" in auth) return auth.response;
  try {
    const course = await currentCourse();
    if (!course) throw new DomainError("course_not_found", "Add a course first");
    const params = await ctx.params;
    const file = readableMeetingFile(getDb(), actorOf(auth.user), course.id, idParam(params.student, "student"), idParam(params.file, "file"));
    const bytes = await readFile(meetingFilePath(dataDir(), course.id, file.storedName)).catch(() => {
      throw new DomainError("file_not_found", "The file is missing on the server");
    });
    const download = file.mime === "application/pdf" || new URL(request.url).searchParams.get("download") === "1";
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": file.mime,
        "content-disposition": disposition(download ? "attachment" : "inline", file.originalName),
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-cache",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
