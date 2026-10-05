import { cookies } from "next/headers";
import { taltechSignInEnabled } from "@/lib/auth/taltech";
import { baseUrl } from "@/lib/auth/invites";
import { microsoftConfig } from "@/lib/auth/microsoft/config";
import { flowCookieName, flowCookieOptions } from "@/lib/auth/microsoft/flow-cookie";
import { continuePage, isNavigation, microsoftStartLimiter, notNavigation, startMicrosoftSignIn } from "@/lib/auth/microsoft/handlers";
import { isSameOriginForm } from "@/lib/auth/origin";
import { clientKey } from "@/lib/auth/uniid/client-limit";

const MAX_FORM_BYTES = 4 * 1024;

function to(location: string): Response {
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

/**
 * Start Sign in with Microsoft: set the sealed flow cookie and send the browser (top-level) to Microsoft. POST from the
 * login page's button or the relay hand-off (`login_hint`, `invite`, `next`) answers with a page that moves on by
 * itself (see `continuePage`); GET (an invite carried over by a link) redirects.
 */
async function start(request: Request, input: Record<string, unknown>, via: "form" | "link"): Promise<Response> {
  const cfg = microsoftConfig();
  if (!cfg) return to("/login?ms_error=unavailable");
  if (microsoftStartLimiter().take(clientKey(request.headers)) > 0) return to("/login?ms_error=rate_limited");
  let started;
  try {
    started = await startMicrosoftSignIn(cfg, input);
  } catch {
    return to("/login?ms_error=unavailable");
  }
  (await cookies()).set(flowCookieName(), started.cookie, flowCookieOptions());
  if (via === "link") return to(started.location);
  return new Response(continuePage(started.location), {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

export async function POST(request: Request) {
  if (!taltechSignInEnabled()) return to("/login");
  if (!isSameOriginForm(request, baseUrl())) return Response.json({ error: "forbidden" }, { status: 403, headers: { "cache-control": "no-store" } });
  if (Number(request.headers.get("content-length") ?? "0") > MAX_FORM_BYTES) return Response.json({ error: "too_large" }, { status: 413 });
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return to("/login");
  }
  return start(request, { login_hint: form.get("login_hint"), invite: form.get("invite"), next: form.get("next") }, "form");
}

export async function GET(request: Request) {
  if (!taltechSignInEnabled()) return to("/login");
  if (!isNavigation(request.headers)) return notNavigation();
  const query = new URL(request.url).searchParams;
  return start(request, { invite: query.get("invite"), next: query.get("next") }, "link");
}
