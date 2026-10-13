import { getDb } from "@/lib/db/db";
import { meetingsWorkbook } from "@/lib/meetings/export";
import { adminFromRequest } from "../../../_lib/admin-route";
import { currentCourse } from "../../../_lib/context";
import { parseFilters } from "../filters";
import { allMeetingsModel } from "../model";

/** The course's TA meetings as Excel, with the same filters as the All meetings page (admins only). */
export async function GET(request: Request): Promise<Response> {
  const auth = await adminFromRequest(request);
  if ("response" in auth) return auth.response;
  const course = await currentCourse();
  if (!course) return Response.json({ error: "Add a course first" }, { status: 400 });
  const filters = parseFilters(Object.fromEntries(new URL(request.url).searchParams));
  const bytes = await meetingsWorkbook(allMeetingsModel(getDb(), course.id, filters));
  const name = `TA_meetings_${course.name.replace(/[^\w.-]+/g, "_")}.xlsx`;
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    },
  });
}
