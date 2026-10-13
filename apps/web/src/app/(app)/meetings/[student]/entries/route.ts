import { actorOf } from "@/lib/auth/server";
import { dataDir, getDb } from "@/lib/db/db";
import { parseMeetingForm } from "@/lib/meetings/form";
import { createMeeting } from "@/lib/meetings/save";
import { errorResponse, userFromMutation } from "../../../_lib/admin-route";
import { currentCourse } from "../../../_lib/context";
import { idParam, noStore, oneUploadAtATime, readMeetingForm } from "../../route-helpers";

/** Log a meeting with the student (multipart: fields, comments and attachments). */
export async function POST(request: Request, ctx: RouteContext<"/meetings/[student]/entries">): Promise<Response> {
  const auth = await userFromMutation(request);
  if ("response" in auth) return auth.response;
  try {
    const course = await currentCourse();
    if (!course) return Response.json({ error: "Add a course first" }, { status: 400, headers: noStore });
    const studentId = idParam((await ctx.params).student, "student");
    const meeting = await oneUploadAtATime(auth.user.id, async () => {
      const form = await parseMeetingForm(await readMeetingForm(request));
      return createMeeting(getDb(), dataDir(), actorOf(auth.user), course.id, studentId, form.input, form.files);
    });
    return Response.json({ ok: true, id: meeting.id }, { status: 201, headers: noStore });
  } catch (error) {
    return errorResponse(error);
  }
}
