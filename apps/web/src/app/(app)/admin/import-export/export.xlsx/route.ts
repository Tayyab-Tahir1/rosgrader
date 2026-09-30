import { actorOf } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { exportCourseWorkbook } from "@/lib/excel/model";
import { adminFromRequest } from "../../../_lib/admin-route";
import { currentCourse } from "../../../_lib/context";

/** The course's grading workbook in the original SharePoint layout. */
export async function GET(request: Request): Promise<Response> {
  const auth = await adminFromRequest(request);
  if ("response" in auth) return auth.response;
  const course = await currentCourse();
  if (!course) return Response.json({ error: "Add a course first" }, { status: 400 });
  const bytes = await exportCourseWorkbook(getDb(), actorOf(auth.admin), course.id);
  const name = `Grading_${course.name.replace(/[^\w.-]+/g, "_")}.xlsx`;
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    },
  });
}
