import "server-only";
import { isSameOrigin } from "@/lib/auth/origin";
import { baseUrl } from "@/lib/auth/invites";
import { getCurrentUser } from "@/lib/auth/server";
import type { User } from "@/lib/db/schema";

const noStore = { "cache-control": "no-store" };

/** Route handlers for admins: 401/403 JSON instead of redirects; same-origin required for non-GET. */
export async function adminFromRequest(request: Request): Promise<{ admin: User } | { response: Response }> {
  if (request.method !== "GET" && !isSameOrigin(request, baseUrl())) {
    return { response: Response.json({ error: "Cross-site request refused" }, { status: 403, headers: noStore }) };
  }
  const user = await getCurrentUser();
  if (!user || !user.active) return { response: Response.json({ error: "Sign in first" }, { status: 401, headers: noStore }) };
  if (user.role !== "admin") return { response: Response.json({ error: "Admins only" }, { status: 403, headers: noStore }) };
  return { admin: user };
}
