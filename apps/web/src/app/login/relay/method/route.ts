import { cookies } from "next/headers";
import { baseUrl } from "@/lib/auth/invites";
import { isSameOrigin } from "@/lib/auth/origin";
import { methodCookieDeletion } from "@/lib/auth/uniid/method-cookie";

/** "Use a different method next time": forget the verification method remembered in this browser (S16). */
export async function DELETE(request: Request) {
  const headers = { "cache-control": "no-store" };
  if (!isSameOrigin(request, baseUrl())) return Response.json({ error: "forbidden" }, { status: 403, headers });
  (await cookies()).delete(methodCookieDeletion());
  return new Response(null, { status: 204, headers });
}
