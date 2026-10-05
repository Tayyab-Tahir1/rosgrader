import type { Db } from "@/lib/db/db";
import { normalizeEmail } from "../authorize";
import type { PendingAttempt } from "./attempt-cookie";
import type { LoginErrorCode } from "./messages";
import type { MethodType } from "./method-cookie";
import { mayStartUniId } from "./precheck";
import type { UniIdRelayProvider } from "./relay-provider";

export interface StartInput {
  email: string;
  password: string;
  invite?: string;
  next?: string;
  /**
   * Connecting Moodle for this signed-in admin: the typed login must be one of theirs (no sign-in gate pre-check).
   * S33 `unbound`: the admin has no Moodle account bound yet, so any typed email may start (saveConnection binds it).
   */
  connect?: { userId: number; logins: readonly string[]; unbound?: boolean };
  /** The method type this browser remembered (S16), passed on to the relay. */
  preferredMethod?: MethodType;
}

export type StartOutcome =
  | { kind: "started"; pending: PendingAttempt }
  | { kind: "refused" }
  | { kind: "failed"; code: LoginErrorCode; status: number; retryAfterSec?: number };

const RELAY_REFUSALS = {
  rate_limited: { code: "rate_limited", status: 429 },
  busy: { code: "busy", status: 429 },
  invalid: { code: "invalid", status: 400 },
  unavailable: { code: "relay_unavailable", status: 503 },
} as const;

/**
 * Start a Uni-ID attempt for this browser: cancel the one it already had, pre-check that the typed email could be
 * admitted (otherwise the relay is never contacted), then hand the credentials to the relay.
 */
export async function startUniIdAttempt(
  db: Pick<Db, "select">,
  provider: Pick<UniIdRelayProvider, "start" | "cancel">,
  input: StartInput,
  previous?: PendingAttempt | null,
): Promise<StartOutcome> {
  if (previous) await provider.cancel(previous.attemptId);
  const email = normalizeEmail(input.email);
  const allowed = input.connect ? input.connect.unbound === true || input.connect.logins.includes(email) : mayStartUniId(db, email, input.invite);
  if (!allowed) return { kind: "refused" };
  const result = input.preferredMethod ? await provider.start(email, input.password, input.preferredMethod) : await provider.start(email, input.password);
  if (!result.ok) {
    const { code, status } = RELAY_REFUSALS[result.error];
    return { kind: "failed", code, status, ...(result.retryAfterSec ? { retryAfterSec: result.retryAfterSec } : {}) };
  }
  return {
    kind: "started",
    pending: input.connect
      ? { attemptId: result.attemptId, email, purpose: "connect", userId: input.connect.userId }
      : { attemptId: result.attemptId, email, ...(input.invite ? { invite: input.invite } : {}), ...(input.next ? { next: input.next } : {}) },
  };
}
