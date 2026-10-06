import { getCurrentUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { openNotification } from "@/lib/notify/inbox";

function to(location: string): Response {
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
}

/**
 * A click on a notification (S34): marks that one read, then goes on to its page — a plain app path, so the relative
 * redirect stays on this site. The list links here with a plain <a> (no prefetch), so only a real click counts.
 */
export async function GET(_request: Request, ctx: RouteContext<"/notifications/[id]">): Promise<Response> {
  const user = await getCurrentUser();
  if (!user || !user.active) return to("/login");
  const { id } = await ctx.params;
  return to(openNotification(getDb(), user.id, /^\d{1,12}$/.test(id) ? Number(id) : 0));
}
