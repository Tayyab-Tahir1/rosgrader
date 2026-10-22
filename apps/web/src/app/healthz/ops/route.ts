import { opsCheck } from "@/lib/ops/check";
import { opsAllowed } from "@/lib/ops/gate";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** S48: deep check for `rosgrader --server-transfer|--server-host`. 404 unless the one-use token file matches (lib/ops/gate.ts). */
export async function GET(request: Request): Promise<Response> {
  if (!opsAllowed(request.headers)) return new Response("Not Found", { status: 404, headers: NO_STORE });
  return Response.json(await opsCheck(), { headers: NO_STORE });
}
