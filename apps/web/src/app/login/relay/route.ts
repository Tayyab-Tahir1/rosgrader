import { cookies } from "next/headers";
import { isSameOrigin } from "@/lib/auth/origin";
import { baseUrl } from "@/lib/auth/invites";
import { safeNext } from "@/lib/auth/redirect";
import { attemptCookieName, attemptCookieOptions, openAttempt, sealAttempt } from "@/lib/auth/uniid/attempt-cookie";
import { clientKey, startLimiter } from "@/lib/auth/uniid/client-limit";
import { loginMode } from "@/lib/auth/uniid/config";
import { finishUniIdLogin } from "@/lib/auth/uniid/finish";
import { type LoginErrorCode, loginErrorMessage } from "@/lib/auth/uniid/messages";
import { UniIdRelayProvider } from "@/lib/auth/uniid/relay-provider";
import type { RelayClientView } from "@/lib/auth/uniid/view";

const noStore = { "cache-control": "no-store" };

function view(body: RelayClientView, status = 200): Response {
  return Response.json(body, { status, headers: noStore });
}

function failed(code: LoginErrorCode, status = 200, retryAfterSec?: number): Response {
  return view({ state: "failed", code, message: loginErrorMessage(code, retryAfterSec), ...(retryAfterSec ? { retryAfterSec } : {}) }, status);
}

function guard(request: Request): Response | null {
  if (loginMode() !== "relay") return Response.json({ error: "disabled" }, { status: 404, headers: noStore });
  if (request.method !== "GET" && !isSameOrigin(request, baseUrl())) return Response.json({ error: "forbidden" }, { status: 403, headers: noStore });
  return null;
}

const START_ERRORS = { rate_limited: 429, busy: 429, invalid: 400, unavailable: 503 } as const;

/** Start a Uni-ID sign-in. The password goes straight to the relay and is not kept, logged or echoed. */
export async function POST(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const email = typeof body?.email === "string" ? body.email : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!email.trim() || !password) return failed("invalid", 400);
  const invite = typeof body?.invite === "string" && /^[\w-]{20,100}$/.test(body.invite) ? body.invite : undefined;
  const next = safeNext(body?.next) ?? undefined;
  const wait = startLimiter().take(clientKey(request));
  if (wait > 0) return failed("rate_limited", 429, wait);

  const provider = UniIdRelayProvider.fromEnv();
  const result = await provider.start(email, password);
  if (!result.ok) {
    const code = result.error === "unavailable" ? "relay_unavailable" : result.error;
    return failed(code, START_ERRORS[result.error], result.retryAfterSec);
  }
  (await cookies()).set(attemptCookieName(), sealAttempt({ attemptId: result.attemptId, invite, next }), attemptCookieOptions());
  return view({ state: "working" }, 201);
}

/** Poll the attempt tied to this browser. On success the session cookie is set and the next page returned. */
export async function GET(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  const store = await cookies();
  const pending = openAttempt(store.get(attemptCookieName())?.value);
  if (!pending) return view({ state: "idle" });
  const { progress, expiresAt } = await UniIdRelayProvider.fromEnv().progress(pending.attemptId);
  switch (progress.state) {
    case "working":
      return view({ state: "working", expiresAt });
    case "mfa_number":
      return view({ state: "mfa_number", number: progress.number, expiresAt });
    case "push_wait":
      return view({ state: "push_wait", expiresAt });
    case "totp_required":
      return view({ state: "totp_required", retry: progress.retry, expiresAt });
    case "failed":
      store.delete(attemptCookieName());
      return failed(progress.code);
    case "verified": {
      store.delete(attemptCookieName());
      const outcome = await finishUniIdLogin(progress.resolved, pending.invite, pending.next);
      if (outcome.ok) return view({ state: "done", redirect: outcome.redirect });
      return view({ state: "failed", code: "refused", message: "", redirect: outcome.redirect });
    }
  }
}

/** Cancel: stop the browser on the relay and forget the attempt. */
export async function DELETE(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  const store = await cookies();
  const pending = openAttempt(store.get(attemptCookieName())?.value);
  if (pending) await UniIdRelayProvider.fromEnv().cancel(pending.attemptId);
  store.delete(attemptCookieName());
  return new Response(null, { status: 204, headers: noStore });
}
