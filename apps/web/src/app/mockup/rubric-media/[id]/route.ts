import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { isMediaId } from "@/lib/media/store";
import { sniff } from "@/lib/media/sniff";

/**
 * Demo-only: serves the synthetic files in fixtures/media (by content hash) to the public /mockup pages,
 * which have no session and so cannot use /api/media. Nothing else on disk is reachable.
 */
let index: Map<string, { file: string; mime: string }> | null = null;

function load(): Map<string, { file: string; mime: string }> {
  if (index) return index;
  const dir = path.resolve(/*turbopackIgnore: true*/ process.cwd(), "../../fixtures/media");
  const next = new Map<string, { file: string; mime: string }>();
  for (const name of readdirSync(dir)) {
    const bytes = new Uint8Array(readFileSync(path.join(/*turbopackIgnore: true*/ dir, name)));
    const type = sniff(bytes);
    if (type) next.set(createHash("sha256").update(bytes).digest("hex"), { file: path.join(/*turbopackIgnore: true*/ dir, name), mime: type.mime });
  }
  index = next;
  return next;
}

export async function GET(_request: Request, ctx: RouteContext<"/mockup/rubric-media/[id]">) {
  const { id } = await ctx.params;
  const entry = isMediaId(id) ? load().get(id) : undefined;
  if (!entry) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(readFileSync(entry.file)), {
    headers: {
      "content-type": entry.mime,
      "x-content-type-options": "nosniff",
      "content-disposition": "inline",
      "cache-control": "public, max-age=3600",
    },
  });
}
