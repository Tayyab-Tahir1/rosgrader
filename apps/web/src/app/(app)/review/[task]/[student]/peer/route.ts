import { actorOf } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { dataDir, getDb } from "@/lib/db/db";
import { peerCopies, peerSharedFile } from "@/lib/grades/similarity";
import { errorResponse, userFromRequest } from "../../../../_lib/admin-route";

const NO_STORE = { "cache-control": "private, no-store" };

function peerIdsParam(raw: string): number[] {
  const ids = raw.split(",").map((part) => (/^\d{1,12}$/.test(part.trim()) ? Number(part) : NaN));
  if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw new DomainError("bad_request", "The list of students to compare is not valid");
  return ids;
}

/**
 * Flagged peers' copies of one shared file (JSON), for the similarity views. `?peers=3,4&file=…` returns this
 * student's file and each chosen peer's copy with the matched ranges (compare view); `?peer=3&file=…` returns the
 * one peer's file (the similarity panel). Both go through the same access checks in `lib/grades/similarity`.
 */
export async function GET(request: Request, ctx: RouteContext<"/review/[task]/[student]/peer">): Promise<Response> {
  const auth = await userFromRequest();
  if ("response" in auth) return auth.response;
  const { task, student } = await ctx.params;
  const sp = new URL(request.url).searchParams;
  try {
    const actor = actorOf(auth.user);
    const file = sp.get("file") ?? "";
    if (sp.has("peers")) {
      const r = await peerCopies(getDb(), dataDir(), actor, Number(task), Number(student), peerIdsParam(sp.get("peers") ?? ""), file);
      return Response.json(r, { headers: NO_STORE });
    }
    const r = await peerSharedFile(getDb(), dataDir(), actor, Number(task), Number(student), Number(sp.get("peer")), file);
    return Response.json(r, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
