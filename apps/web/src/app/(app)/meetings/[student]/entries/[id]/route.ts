import { actorOf } from "@/lib/auth/server";
import { dataDir, getDb } from "@/lib/db/db";
import { parseMeetingForm } from "@/lib/meetings/form";
import { deleteMeeting, updateMeeting } from "@/lib/meetings/save";
import { errorResponse, userFromMutation } from "../../../../_lib/admin-route";
import { currentCourse } from "../../../../_lib/context";
import { idParam, noStore, oneUploadAtATime, readMeetingForm } from "../../../route-helpers";

/** Change a meeting (its TA or an admin): the whole form again, plus `removeFile` ids. */
export async function POST(request: Request, ctx: RouteContext<"/meetings/[student]/entries/[id]">): Promise<Response> {
  const auth = await userFromMutation(request);
  if ("response" in auth) return auth.response;
  try {
    const course = await currentCourse();
    if (!course) return Response.json({ error: "Add a course first" }, { status: 400, headers: noStore });
    const params = await ctx.params;
    const studentId = idParam(params.student, "student");
    const meetingId = idParam(params.id, "meeting");
    await oneUploadAtATime(auth.user.id, async () => {
      const form = await parseMeetingForm(await readMeetingForm(request));
      await updateMeeting(getDb(), dataDir(), actorOf(auth.user), course.id, studentId, meetingId, form.input, form.files, form.removeFileIds);
    });
    return Response.json({ ok: true }, { headers: noStore });
  } catch (error) {
    return errorResponse(error);
  }
}

/** Delete a meeting with its comments and attachments (its TA or an admin). */
export async function DELETE(request: Request, ctx: RouteContext<"/meetings/[student]/entries/[id]">): Promise<Response> {
  const auth = await userFromMutation(request);
  if ("response" in auth) return auth.response;
  try {
    const course = await currentCourse();
    if (!course) return Response.json({ error: "Add a course first" }, { status: 400, headers: noStore });
    const params = await ctx.params;
    await deleteMeeting(getDb(), dataDir(), actorOf(auth.user), course.id, idParam(params.student, "student"), idParam(params.id, "meeting"));
    return Response.json({ ok: true }, { headers: noStore });
  } catch (error) {
    return errorResponse(error);
  }
}
