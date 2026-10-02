import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import { users } from "@/lib/db/schema";
import { normalizeEmail } from "../authorize";
import { homeFor } from "../home";
import { safeNext } from "../redirect";
import { ClientLimiter } from "../uniid/client-limit";
import type { MicrosoftConfig } from "./config";
import { openFlow, sealFlow } from "./flow-cookie";
import { admitMicrosoftIdentity } from "./gate";
import { beginSignIn, completeSignIn } from "./oidc";

const INVITE = /^[\w-]{20,100}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{1,63}$/;

const field = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/**
 * POST /login/microsoft (the login button, or the hand-off with `login_hint`) and GET with an invite carried over:
 * the Microsoft authorization URL and the sealed flow cookie. Malformed extras are dropped, never echoed.
 */
export async function startMicrosoftSignIn(cfg: MicrosoftConfig, input: Record<string, unknown>): Promise<{ location: string; cookie: string }> {
  const invite = field(input.invite);
  const hint = normalizeEmail(field(input.login_hint));
  const next = safeNext(field(input.next));
  const { url, flow } = await beginSignIn(cfg, {
    ...(INVITE.test(invite) ? { invite } : {}),
    ...(next ? { next } : {}),
    ...(EMAIL.test(hint) ? { loginHint: hint } : {}),
  });
  return { location: url.href, cookie: sealFlow(flow) };
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/**
 * The answer to the POST: a minimal page that moves on to Microsoft with a top-level meta refresh. A 303 straight to
 * Microsoft would be refused by the browser, because CSP `form-action 'self'` also covers a form's redirects; the CSP
 * stays as it is and no script is needed. The link is the manual fallback.
 */
export function continuePage(location: string): string {
  const url = escapeHtml(location);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0; url='${url}'"><title>Continuing to Microsoft…</title></head><body><p>Continuing to Microsoft… <a href="${url}">Continue</a></p></body></html>`;
}

const CALLBACK_FIELDS = { code: 4096, state: 256, iss: 512, error: 128, error_description: 1024 } as const;

/** The only query fields the callback reads, each bounded (anything else Microsoft or a visitor adds is ignored). */
export function callbackParams(query: URLSearchParams): URLSearchParams {
  const kept = new URLSearchParams();
  for (const [name, max] of Object.entries(CALLBACK_FIELDS)) {
    const value = query.get(name);
    if (value !== null && value.length <= max) kept.set(name, value);
  }
  return kept;
}

export type FinishOutcome = { kind: "session"; userId: number; redirect: string } | { kind: "redirect"; location: string };

function failed(db: Db, reason: string): FinishOutcome {
  audit(db, { actorId: null, action: "login.microsoft", meta: { result: "failed", reason } });
  return { kind: "redirect", location: `/login?ms_error=${reason}` };
}

/**
 * GET /login/microsoft/callback: the flow cookie must exist and match `state`; openid-client verifies the code exchange
 * and the ID token; then the invite-only gate decides. The caller starts the session on `kind: "session"`.
 */
export async function finishMicrosoftSignIn(db: Db, cfg: MicrosoftConfig, query: URLSearchParams, cookie: string | undefined): Promise<FinishOutcome> {
  const params = callbackParams(query);
  const flow = openFlow(cookie);
  if (!flow) return failed(db, "expired_state");
  const result = await completeSignIn(cfg, params, flow);
  if (!result.ok) return failed(db, result.code);
  const admitted = admitMicrosoftIdentity(db, result.identity, flow.invite ?? null, { loginHint: flow.loginHint });
  if (!admitted.ok) return { kind: "redirect", location: `/not-invited?reason=${admitted.reason}` };
  const user = db.select({ role: users.role }).from(users).where(eq(users.id, admitted.userId)).get();
  return { kind: "session", userId: admitted.userId, redirect: safeNext(flow.next) ?? homeFor(user ?? { role: "grader" }) };
}

/**
 * Only a top-level navigation (`Sec-Fetch-Mode: navigate` with `Sec-Fetch-Dest: document`, or a client that sends no
 * fetch metadata) may take a rate-limit token on the GET endpoints: cross-site iframes, images, scripts or fetches are
 * answered 400 without counting, so another site cannot drain someone's sign-in budget.
 */
export function isNavigation(headers: Headers): boolean {
  const mode = headers.get("sec-fetch-mode");
  const dest = headers.get("sec-fetch-dest");
  return (mode === null || mode === "navigate") && (dest === null || dest === "document");
}

export function notNavigation(): Response {
  return new Response(null, { status: 400, headers: { "cache-control": "no-store" } });
}

const globalForLimiter = globalThis as unknown as { rosgraderMsStart?: ClientLimiter; rosgraderMsCallback?: ClientLimiter };

/** Starting Microsoft sign-ins: 20 per client per 15 min. */
export function microsoftStartLimiter(): ClientLimiter {
  globalForLimiter.rosgraderMsStart ??= new ClientLimiter(20);
  return globalForLimiter.rosgraderMsStart;
}

/** Callbacks: 20 per client per 15 min (each needs a fresh flow cookie, so more means someone is guessing). */
export function microsoftCallbackLimiter(): ClientLimiter {
  globalForLimiter.rosgraderMsCallback ??= new ClientLimiter(20);
  return globalForLimiter.rosgraderMsCallback;
}
