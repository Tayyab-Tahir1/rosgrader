import "server-only";
import { isSameOrigin } from "@/lib/auth/origin";
import { baseUrl } from "@/lib/auth/invites";
import { getCurrentUser } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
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

/** Route handlers for any signed-in, active user (per-student access is checked by the caller). */
export async function userFromRequest(): Promise<{ user: User } | { response: Response }> {
  const user = await getCurrentUser();
  if (!user || !user.active) return { response: Response.json({ error: "Sign in first" }, { status: 401, headers: noStore }) };
  return { user };
}

/** Mutating route handlers for any signed-in, active user: like userFromRequest, plus same-origin (S45 meetings). */
export async function userFromMutation(request: Request): Promise<{ user: User } | { response: Response }> {
  if (!isSameOrigin(request, baseUrl())) {
    return { response: Response.json({ error: "Cross-site request refused" }, { status: 403, headers: noStore }) };
  }
  return userFromRequest();
}

/** Map lib errors to JSON responses (403 for access, 404 for missing, 400 otherwise). */
export function errorResponse(error: unknown): Response {
  if (error instanceof AccessDeniedError) return Response.json({ error: error.message }, { status: 403, headers: noStore });
  if (error instanceof DomainError) {
    if (error.code === "rotation_unconfirmed") return Response.json({ error: error.message }, { status: 403, headers: noStore });
    if (error.code === "upload_busy") return Response.json({ error: error.message }, { status: 429, headers: noStore });
    const status = /not_found|not_cached|not_analysed/.test(error.code) ? 404 : error.code.endsWith("too_large") ? 413 : 400;
    return Response.json({ error: error.message }, { status, headers: noStore });
  }
  throw error;
}
