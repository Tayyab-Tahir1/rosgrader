import { cookies } from "next/headers";
import { taltechSignInEnabled } from "@/lib/auth/taltech";
import { microsoftConfig } from "@/lib/auth/microsoft/config";
import { flowCookieDeletion, flowCookieName } from "@/lib/auth/microsoft/flow-cookie";
import { finishMicrosoftSignIn, isNavigation, microsoftCallbackLimiter, notNavigation } from "@/lib/auth/microsoft/handlers";
import { startSession } from "@/lib/auth/server";
import { clientKey } from "@/lib/auth/uniid/client-limit";
import { getDb } from "@/lib/db/db";

function to(location: string): Response {
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

/**
 * Microsoft sends the browser back here (public, GET only, top-level navigations only, rate-limited). The flow cookie is used once and cleared,
 * whatever the outcome; on success the normal session cookie is set and the browser goes on to `next`.
 */
export async function GET(request: Request) {
  if (!taltechSignInEnabled()) return to("/login");
  if (!isNavigation(request.headers)) return notNavigation();
  const cfg = microsoftConfig();
  if (!cfg) return to("/login?ms_error=unavailable");
  if (microsoftCallbackLimiter().take(clientKey(request.headers)) > 0) return to("/login?ms_error=rate_limited");
  const store = await cookies();
  const sealed = store.get(flowCookieName())?.value;
  store.delete(flowCookieDeletion());
  const outcome = await finishMicrosoftSignIn(getDb(), cfg, new URL(request.url).searchParams, sealed);
  if (outcome.kind === "redirect") return to(outcome.location);
  await startSession(outcome.userId, "microsoft");
  return to(outcome.redirect);
}
