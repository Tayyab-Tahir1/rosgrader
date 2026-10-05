import { cookies } from "next/headers";
import { audit } from "@/lib/audit";
import { isSameOrigin } from "@/lib/auth/origin";
import { baseUrl } from "@/lib/auth/invites";
import { safeNext } from "@/lib/auth/redirect";
import { getCurrentUser } from "@/lib/auth/server";
import { signInOptions } from "@/lib/auth/signin-options";
import { taltechSignInEnabled } from "@/lib/auth/taltech";
import { attemptCookieDeletion, attemptCookieName, attemptCookieOptions, openAttempt, type PendingAttempt, sealAttempt } from "@/lib/auth/uniid/attempt-cookie";
import { BodyTooLargeError, readJsonLimited } from "@/lib/auth/uniid/body";
import { clientKey, startLimiter } from "@/lib/auth/uniid/client-limit";
import { loginMode } from "@/lib/auth/uniid/config";
import { PollLimiter, StepAuditOnce } from "@/lib/auth/uniid/poll-guard";
import { auditGuidedStep } from "@/lib/auth/uniid/guided";
import { finishUniIdLogin } from "@/lib/auth/uniid/finish";
import { handoffIfNeeded } from "@/lib/auth/uniid/handoff";
import { type LoginErrorCode, loginErrorMessage } from "@/lib/auth/uniid/messages";
import { methodCookieName, readMethod } from "@/lib/auth/uniid/method-cookie";
import { type ResolvedIdentity } from "@/lib/auth/uniid/moodle-identity";
import { type UniIdProgress, UniIdRelayProvider } from "@/lib/auth/uniid/relay-provider";
import { startUniIdAttempt } from "@/lib/auth/uniid/start";
import type { RelayClientView } from "@/lib/auth/uniid/view";
import { getDb } from "@/lib/db/db";
import { connectUnbound, saveConnection } from "@/lib/moodle/access/connections";
import { CONNECT_ERRORS, connectErrorMessage } from "@/lib/moodle/access/messages";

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

/** People sign in with a password (S33): the relay serves only Admin → Moodle connection unless the operator's emergency flag is on. */
function signInDisabled(): Response {
  return Response.json({ error: "disabled" }, { status: 404, headers: noStore });
}

/**
 * Connecting Moodle (Admin → Moodle connection): a signed-in admin, typing one of their own logins — or, while no Moodle
 * account is bound to them yet, any Moodle account (saveConnection decides whether it is free to bind).
 */
async function connectFor(): Promise<{ userId: number; logins: string[]; unbound: boolean } | null> {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") return null;
  return { userId: user.id, logins: [...new Set([user.email, user.username].map((v) => v.trim().toLowerCase()))], unbound: connectUnbound(user) };
}

/**
 * Start a Uni-ID sign-in (or, with `purpose: "connect"`, a signed-in admin's Moodle connection). Order: per-client
 * limit → bounded body → pre-check (only people the gate could admit reach the relay) → relay. The password goes
 * straight to the relay and is not kept, logged or echoed.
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
  if (body?.purpose !== "connect" && !taltechSignInEnabled()) return signInDisabled();
  const email = typeof body?.email === "string" ? body.email : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!email.trim() || !password) return failed("invalid", 400);
  const connect = body?.purpose === "connect" ? await connectFor() : undefined;
  if (connect === null) return failed("invalid", 403);
  if (!connect && !signInOptions(getDb()).password) return failed("password_disabled", 403);
  const invite = typeof body?.invite === "string" && /^[\w-]{20,100}$/.test(body.invite) ? body.invite : undefined;
  const next = safeNext(body?.next) ?? undefined;

  const store = await cookies();
  const previous = openAttempt(store.get(attemptCookieName())?.value);
  const preferredMethod = readMethod(store.get(methodCookieName())?.value);
  const input = { email, password, invite, next, ...(connect ? { connect } : {}), ...(preferredMethod ? { preferredMethod } : {}) };
  const outcome = await startUniIdAttempt(getDb(), UniIdRelayProvider.fromEnv(), input, previous);
  await settleAfter(started);
  switch (outcome.kind) {
    case "started":
      store.set(attemptCookieName(), sealAttempt(outcome.pending), attemptCookieOptions());
      return view({ state: "working" }, 201);
    case "refused":
      store.delete(attemptCookieDeletion());
      return connect ? view({ state: "failed", code: "not_same_person", message: CONNECT_ERRORS.not_same_person }, 403) : failed("not_invited", 403);
    case "failed":
      store.delete(attemptCookieDeletion());
      return failed(outcome.code, outcome.status, outcome.retryAfterSec);
  }
}

/**
 * Password first, Microsoft hand-off: a step only the user's own browser can do cancels the relay attempt and sends
 * the page to Microsoft. When connecting Moodle there is nothing to hand off to: the admin is pointed at the paste flow.
 */
async function browserOnly(provider: UniIdRelayProvider, pending: PendingAttempt, progress: UniIdProgress): Promise<Response | null> {
  if (progress.state !== "failed" && progress.state !== "guided_step") return null;
  const db = getDb();
  const handoff = await handoffIfNeeded(provider, pending, progress, signInOptions(db));
  if (!handoff) return null;
  (await cookies()).delete(attemptCookieDeletion());
  const trigger = progress.state === "failed" ? progress.code : "guided_step";
  if (pending.purpose === "connect") return view({ state: "failed", code: "browser_only", message: CONNECT_ERRORS.browser_only });
  audit(db, { actorId: null, action: "login.handoff", target: `email:${pending.email}`, meta: { trigger } });
  return view(handoff);
}

async function finishConnect(pending: PendingAttempt, resolved: ResolvedIdentity): Promise<Response> {
  const user = await getCurrentUser();
  if (!user || user.id !== pending.userId) return failed("expired");
  const saved = saveConnection(getDb(), user.id, resolved, "relay");
  if (saved.ok) return view({ state: "done", redirect: `/admin/moodle?connected=relay${saved.sameToken ? "&same=1" : ""}` });
  return view({ state: "failed", code: saved.reason, message: connectErrorMessage(saved.reason, user) });
}

/** Poll the attempt tied to this browser. On success the session cookie is set and the next page returned. */
export async function GET(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  const store = await cookies();
  const pending = openAttempt(store.get(attemptCookieName())?.value);
  if (!pending) return view({ state: "idle" });
  if (pending.purpose !== "connect" && !taltechSignInEnabled()) {
    store.delete(attemptCookieDeletion());
    return signInDisabled();
  }
  if (!pollLimiter.take(pending.attemptId)) return Response.json({ error: "slow_down" }, { status: 429, headers: { ...noStore, "retry-after": "1" } });
  const seen = new URL(request.url).searchParams.get("step");
  const seenStep = seen !== null && /^\d{1,9}$/.test(seen) ? Number(seen) : undefined;
  const provider = UniIdRelayProvider.fromEnv();
  const { progress, expiresAt } = await provider.progress(pending.attemptId, seenStep);
  const handedOff = await browserOnly(provider, pending, progress);
  if (handedOff) return handedOff;
  // Only whether one is remembered goes to the page (to offer "Use a different method next time"), never which.
  const remembered = readMethod(store.get(methodCookieName())?.value) ? { remembered: true } : {};
  switch (progress.state) {
    case "guided_step":
      // Audited once per (attempt, step) on this server, whatever step number the browser claims to have seen.
      if (stepAudits.firstTime(pending.attemptId, progress.step.id)) auditGuidedStep(getDb(), progress.step);
      return view({ state: "guided_step", step: progress.step, expiresAt });
    case "working":
      return view({ state: "working", expiresAt });
    case "mfa_number":
      return view({ state: "mfa_number", number: progress.number, expiresAt, ...remembered });
    case "push_wait":
      return view({ state: "push_wait", expiresAt, ...remembered });
    case "totp_required":
      return view({ state: "totp_required", retry: progress.retry, via: progress.via, expiresAt, ...remembered });
    case "choose_method":
      return view({ state: "choose_method", options: progress.options, expiresAt, ...remembered });
    case "call_wait":
      return view({ state: "call_wait", expiresAt, ...remembered });
    case "failed":
      store.delete(attemptCookieDeletion());
      return failed(progress.code);
    case "verified": {
      store.delete(attemptCookieDeletion());
      if (pending.purpose === "connect") return finishConnect(pending, progress.resolved);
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
  store.delete(attemptCookieDeletion());
  return new Response(null, { status: 204, headers: noStore });
}
