import { actorOf } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { scoresCsv } from "@/lib/grades/export";
import { adminFromRequest } from "../../../_lib/admin-route";
import { currentCourse } from "../../../_lib/context";

/** Every task × student score with its parts: rubric, adjustments, override, computed and final. */
export async function GET(request: Request): Promise<Response> {
  const auth = await adminFromRequest(request);
  if ("response" in auth) return auth.response;
  const course = await currentCourse();
  if (!course) return Response.json({ error: "Add a course first" }, { status: 400 });
  const csv = scoresCsv(getDb(), actorOf(auth.admin), course.id);
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="scores_${course.name.replace(/[^\w.-]+/g, "_")}.csv"`,
      "cache-control": "no-store",
    },
  });
}
