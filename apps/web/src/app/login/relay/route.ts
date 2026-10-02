import { cookies } from "next/headers";
import { isSameOrigin } from "@/lib/auth/origin";
import { baseUrl } from "@/lib/auth/invites";
import { safeNext } from "@/lib/auth/redirect";
import { attemptCookieName, attemptCookieOptions, openAttempt, sealAttempt } from "@/lib/auth/uniid/attempt-cookie";
import { BodyTooLargeError, readJsonLimited } from "@/lib/auth/uniid/body";
import { clientKey, startLimiter } from "@/lib/auth/uniid/client-limit";
import { loginMode } from "@/lib/auth/uniid/config";
import { PollLimiter, StepAuditOnce } from "@/lib/auth/uniid/poll-guard";
import { auditGuidedStep } from "@/lib/auth/uniid/guided";
import { finishUniIdLogin } from "@/lib/auth/uniid/finish";
import { type LoginErrorCode, loginErrorMessage } from "@/lib/auth/uniid/messages";
import { UniIdRelayProvider } from "@/lib/auth/uniid/relay-provider";
import { startUniIdAttempt } from "@/lib/auth/uniid/start";
import type { RelayClientView } from "@/lib/auth/uniid/view";
import { getDb } from "@/lib/db/db";

const noStore = { "cache-control": "no-store" };

/** Per attempt: at most about three polls a second (the page polls once a second), and each guided step audited once. */
const pollLimiter = new PollLimiter(300);
const stepAudits = new StepAuditOnce();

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

const MAX_BODY_BYTES = 8 * 1024;
/** Admitted and refused starts take about as long, so the answer time doesn't tell which emails are known. */
const MIN_START_MS = 350;

async function settleAfter(started: number): Promise<void> {
  const wait = MIN_START_MS + Math.floor(Math.random() * 150) - (Date.now() - started);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}

/**
 * Start a Uni-ID sign-in. Order: per-client limit → bounded body → pre-check (only people the gate could admit
 * reach the relay) → relay. The password goes straight to the relay and is not kept, logged or echoed.
 */
export async function POST(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  const started = Date.now();
  const wait = startLimiter().take(clientKey(request.headers));
  if (wait > 0) return failed("rate_limited", 429, wait);
  let body: Record<string, unknown> | null;
  try {
    const parsed = await readJsonLimited(request, MAX_BODY_BYTES);
    body = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch (error) {
    if (error instanceof BodyTooLargeError) return failed("body_too_large", 413);
    throw error;
  }
  const email = typeof body?.email === "string" ? body.email : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!email.trim() || !password) return failed("invalid", 400);
  const invite = typeof body?.invite === "string" && /^[\w-]{20,100}$/.test(body.invite) ? body.invite : undefined;
  const next = safeNext(body?.next) ?? undefined;

  const store = await cookies();
  const previous = openAttempt(store.get(attemptCookieName())?.value);
  const outcome = await startUniIdAttempt(getDb(), UniIdRelayProvider.fromEnv(), { email, password, invite, next }, previous);
  await settleAfter(started);
  switch (outcome.kind) {
    case "started":
      store.set(attemptCookieName(), sealAttempt(outcome.pending), attemptCookieOptions());
      return view({ state: "working" }, 201);
    case "refused":
      store.delete(attemptCookieName());
      return failed("not_invited", 403);
    case "failed":
      store.delete(attemptCookieName());
      return failed(outcome.code, outcome.status, outcome.retryAfterSec);
  }
}

/** Poll the attempt tied to this browser. On success the session cookie is set and the next page returned. */
export async function GET(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  const store = await cookies();
  const pending = openAttempt(store.get(attemptCookieName())?.value);
  if (!pending) return view({ state: "idle" });
  if (!pollLimiter.take(pending.attemptId)) return Response.json({ error: "slow_down" }, { status: 429, headers: { ...noStore, "retry-after": "1" } });
  const seen = new URL(request.url).searchParams.get("step");
  const seenStep = seen !== null && /^\d{1,9}$/.test(seen) ? Number(seen) : undefined;
  const { progress, expiresAt } = await UniIdRelayProvider.fromEnv().progress(pending.attemptId, seenStep);
  switch (progress.state) {
    case "guided_step":
      // Audited once per (attempt, step) on this server, whatever step number the browser claims to have seen.
      if (stepAudits.firstTime(pending.attemptId, progress.step.id)) auditGuidedStep(getDb(), progress.step);
      return view({ state: "guided_step", step: progress.step, expiresAt });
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
      const outcome = await finishUniIdLogin(progress.resolved, { invite: pending.invite, next: pending.next, typedEmail: pending.email });
      if (outcome.ok) return view({ state: "done", redirect: outcome.redirect });
      if (outcome.code) return failed(outcome.code);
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
