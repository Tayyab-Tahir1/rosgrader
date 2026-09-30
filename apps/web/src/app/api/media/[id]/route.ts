import { getCurrentUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { serveMedia } from "@/lib/media/http";
import { mediaDir } from "@/lib/media/store";

/** Rubric media for signed-in users (content-hash ids, byte ranges for video). */
export async function GET(request: Request, ctx: RouteContext<"/api/media/[id]">) {
  const { id } = await ctx.params;
  return serveMedia(request, id, { user: await getCurrentUser(), db: getDb(), dir: mediaDir() });
}
