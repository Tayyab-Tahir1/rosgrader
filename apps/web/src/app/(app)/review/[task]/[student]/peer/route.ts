import { actorOf } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { dataDir, getDb } from "@/lib/db/db";
import { JobAbortedError, JobTimeoutError, peerCopies, peerSharedFile, serialPerUser } from "@/lib/grades/similarity";
import { errorResponse, userFromRequest } from "../../../../_lib/admin-route";

const NO_STORE = { "cache-control": "private, no-store" };

function peerIdsParam(raw: string): number[] {
  const ids = raw.split(",").map((part) => (/^\d{1,12}$/.test(part.trim()) ? Number(part) : NaN));
  if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw new DomainError("bad_request", "The list of students to compare is not valid");
  return ids;
}

/** `pf=<student id>:<peer file>` (repeatable) → the peer file to open for each student. */
function peerFilesParam(values: string[]): Record<number, string> {
  const out: Record<number, string> = {};
  for (const value of values) {
    const at = value.indexOf(":");
    const id = at > 0 && /^\d{1,12}$/.test(value.slice(0, at)) ? Number(value.slice(0, at)) : NaN;
    if (!Number.isSafeInteger(id) || id <= 0 || at === value.length - 1) throw new DomainError("bad_request", "The peer file choice is not valid");
    out[id] = value.slice(at + 1);
  }
  return out;
}

function lineParam(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  if (!/^\d{1,7}$/.test(raw) || Number(raw) < 1) throw new DomainError("bad_request", "The line is not valid");
  return Number(raw);
}

/**
 * Flagged peers' copies of one shared file (JSON), for the similarity views. `?peers=3,4&file=…[&line=…][&pf=3:path]` returns this
 * student's file and each chosen peer's copy with the matched ranges (compare view; one comparison at a time per user); `?peer=3&file=…` returns the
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
      const peers = peerIdsParam(sp.get("peers") ?? "");
      const options = { line: lineParam(sp.get("line")), peerFiles: peerFilesParam(sp.getAll("pf")) };
      const r = await serialPerUser(actor.id, (signal) => peerCopies(getDb(), dataDir(), actor, Number(task), Number(student), peers, file, { ...options, signal }), { signal: request.signal });
      return Response.json(r, { headers: NO_STORE });
    }
    const r = await peerSharedFile(getDb(), dataDir(), actor, Number(task), Number(student), Number(sp.get("peer")), file);
    return Response.json(r, { headers: NO_STORE });
  } catch (error) {
    // the client left while the comparison waited for its turn: nobody is listening
    if (error instanceof JobAbortedError) return new Response(null, { status: 499 });
    if (error instanceof JobTimeoutError) return Response.json({ error: error.message }, { status: 504, headers: NO_STORE });
    return errorResponse(error);
  }
}
