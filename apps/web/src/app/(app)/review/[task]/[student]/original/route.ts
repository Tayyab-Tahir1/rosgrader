import { readFile } from "node:fs/promises";
import JSZip from "jszip";
import { assertStudentAccess } from "@/lib/allocation/access";
import { assertRotationConfirmedToView } from "@/lib/allocation/drops";
import { actorOf } from "@/lib/auth/server";
import { dataDir, getDb } from "@/lib/db/db";
import { cachedSubmission } from "@/lib/grades/analysis";
import { errorResponse, userFromRequest } from "../../../../_lib/admin-route";

/** "Download original": the submitted file as Moodle had it (several files are bundled into one zip). */
export async function GET(_request: Request, ctx: RouteContext<"/review/[task]/[student]/original">): Promise<Response> {
  const auth = await userFromRequest();
  if ("response" in auth) return auth.response;
  const { task, student } = await ctx.params;
  try {
    const access = assertStudentAccess(getDb(), actorOf(auth.user), Number(task), Number(student));
    assertRotationConfirmedToView(getDb(), access, Number(task), Number(student));
    const cached = await cachedSubmission(getDb(), dataDir(), Number(task), Number(student));
    if (!cached) return Response.json({ error: "Open the student first — the files are not downloaded yet" }, { status: 404 });
    let bytes: Uint8Array;
    let name: string;
    if (cached.files.length === 1) {
      bytes = await readFile(cached.files[0].path);
      name = cached.files[0].name;
    } else {
      const zip = new JSZip();
      for (const f of cached.files) zip.file(f.name, await readFile(f.path));
      bytes = await zip.generateAsync({ type: "uint8array" });
      name = `submission-${student}.zip`;
    }
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="${name.replace(/[^\w.-]+/g, "_")}"`,
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
