import { actorOf } from "@/lib/auth/server";
import { dataDir, getDb } from "@/lib/db/db";
import { peerSharedFile } from "@/lib/grades/similarity";
import { errorResponse, userFromRequest } from "../../../../_lib/admin-route";

/** The flagged peer's copy of one shared file (JSON), for the similarity side-by-side view. */
export async function GET(request: Request, ctx: RouteContext<"/review/[task]/[student]/peer">): Promise<Response> {
  const auth = await userFromRequest();
  if ("response" in auth) return auth.response;
  const { task, student } = await ctx.params;
  const sp = new URL(request.url).searchParams;
  try {
    const r = await peerSharedFile(getDb(), dataDir(), actorOf(auth.user), Number(task), Number(student), Number(sp.get("peer")), sp.get("file") ?? "");
    return Response.json(r, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
