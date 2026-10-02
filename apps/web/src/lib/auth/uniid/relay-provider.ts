import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { users } from "@/lib/db/schema";
import { type ConnectVia, saveConnection } from "@/lib/moodle/access/connections";
import type { Db } from "@/lib/db/db";
import { normalizeEmail } from "../authorize";
import { admitIdentity } from "../gate";
import type { AdmitResult, IdentityProvider, VerifiedIdentity } from "../types";
import { storeCapabilities } from "./capabilities";
import { moodleUrl, relaySecret, relayUrl } from "./config";
import type { LoginErrorCode } from "./messages";
import type { MethodType } from "./method-cookie";
import { identityLogins, resolveMoodleIdentity, type ResolvedIdentity } from "./moodle-identity";
import { type CommandResult, type CreateAttemptResult, type GuidedActionRequest, RelayClient } from "./relay-client";
import type { GuidedStepView, MethodOptionView } from "./view";

/** What the login page needs to render next. */
export type UniIdProgress =
  | { state: "working" }
  | { state: "mfa_number"; number: string }
  | { state: "push_wait" }
  | { state: "totp_required"; retry: boolean; via: "sms" | "app" }
  | { state: "choose_method"; options: MethodOptionView[] }
  | { state: "call_wait" }
  | { state: "guided_step"; step: GuidedStepView }
  | { state: "verified"; resolved: ResolvedIdentity }
  | { state: "failed"; code: LoginErrorCode };

export interface ProgressView {
  progress: UniIdProgress;
  expiresAt?: string;
}

export class NotVerifiedError extends Error {
  constructor(readonly progress: UniIdProgress) {
    super("Uni-ID sign-in is not complete");
    this.name = "NotVerifiedError";
  }
}

const OPTION_TYPES = new Set(["push", "app_code", "sms", "call"]);
const MAX_OPTIONS = 8;

/** The relay's options, re-checked before they reach the page: known types, plain ids, short labels. */
export function methodOptions(raw: unknown): MethodOptionView[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isOption)
    .slice(0, MAX_OPTIONS)
    .map((o) => ({ id: o.id, type: o.type, label: o.label.slice(0, 80) }));
}

function isOption(value: unknown): value is MethodOptionView {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  return typeof o.id === "string" && /^[A-Za-z0-9_#-]{1,40}$/.test(o.id) && typeof o.type === "string" && OPTION_TYPES.has(o.type) && typeof o.label === "string";
}

/**
 * Uni-ID through the relay: the relay performs the Microsoft SSO and returns a Moodle token; this provider
 * turns that token into a VerifiedIdentity via the Moodle web service. The password only passes through `start`.
 */
export class UniIdRelayProvider implements IdentityProvider {
  readonly id = "uniid-relay";

  constructor(
    private readonly client: RelayClient,
    private readonly resolve: (token: string) => Promise<ResolvedIdentity>,
  ) {}

  static fromEnv(): UniIdRelayProvider {
    const baseUrl = moodleUrl();
    return new UniIdRelayProvider(new RelayClient(relayUrl(), relaySecret()), (token) => resolveMoodleIdentity(token, { baseUrl }));
  }

  start(email: string, password: string, preferredMethod?: MethodType): Promise<CreateAttemptResult> {
    return this.client.create(email.trim().toLowerCase(), password, preferredMethod);
  }

  /** `seenStep`: the guided step the browser already has; its screenshot is not sent again. */
  async progress(attemptId: string, seenStep?: number): Promise<ProgressView> {
    let view;
    try {
      view = await this.client.get(attemptId, seenStep);
    } catch {
      return { progress: { state: "failed", code: "relay_unavailable" } };
    }
    if (!view) return { progress: { state: "failed", code: "expired" } };
    const status = view.status;
    const expiresAt = view.expiresAt;
    switch (status.state) {
      case "starting":
      case "credentials_sent":
        return { progress: { state: "working" }, expiresAt };
      case "mfa_number":
        return { progress: { state: "mfa_number", number: status.number }, expiresAt };
      case "push_wait":
        return { progress: { state: "push_wait" }, expiresAt };
      case "totp_required":
        return { progress: { state: "totp_required", retry: status.retry, via: status.via === "sms" ? "sms" : "app" }, expiresAt };
      case "choose_method":
        return { progress: { state: "choose_method", options: methodOptions(status.options) }, expiresAt };
      case "call_wait":
        return { progress: { state: "call_wait" }, expiresAt };
      case "guided_step":
        return { progress: { state: "guided_step", step: status.step }, expiresAt };
      case "error":
        return { progress: { state: "failed", code: status.code } };
      case "done": {
        await this.client.cancel(attemptId);
        if (!("token" in status)) return { progress: { state: "failed", code: "expired" } };
        try {
          return { progress: { state: "verified", resolved: await this.resolve(status.token) } };
        } catch {
          return { progress: { state: "failed", code: "identity_failed" } };
        }
      }
    }
  }

  submitTotp(attemptId: string, code: string): Promise<CommandResult> {
    return this.client.submitTotp(attemptId, code);
  }

  guided(attemptId: string, action: GuidedActionRequest): Promise<CommandResult> {
    return this.client.guided(attemptId, action);
  }

  useCode(attemptId: string): Promise<CommandResult> {
    return this.client.useCode(attemptId);
  }

  choose(attemptId: string, id: string): Promise<{ result: CommandResult; type?: string }> {
    return this.client.choose(attemptId, id);
  }

  cancel(attemptId: string): Promise<void> {
    return this.client.cancel(attemptId);
  }

  /** IdentityProvider: `{ attemptId }` of a finished attempt → the verified identity (with its Moodle token). */
  async authenticate(input: Record<string, string>): Promise<VerifiedIdentity> {
    const { progress } = await this.progress(input.attemptId ?? "");
    if (progress.state !== "verified") throw new NotVerifiedError(progress);
    return progress.resolved.identity;
  }
}

/**
 * The login gate for a resolved Uni-ID identity: bootstrap / existing user / invite (S1's admitIdentity), then the
 * capability report. An admin's Moodle access becomes their Moodle connection (S14 "bonus connection", same-person
 * binding); a grader's token is used only to prove who they are and is not kept.
 */
export function admitResolved(db: Db, resolved: ResolvedIdentity, inviteToken?: string | null, via: ConnectVia = "relay", now: Date = new Date()): AdmitResult {
  const result = admitIdentity(db, resolved.identity, inviteToken, now);
  if (!result.ok) return result;
  storeCapabilities(db, result.userId, resolved.capabilities);
  const role = db.select({ role: users.role }).from(users).where(eq(users.id, result.userId)).get()?.role;
  if (role === "admin" && resolved.identity.moodleToken) saveConnection(db, result.userId, resolved, via, now);
  return result;
}

export type RelayAdmitResult = AdmitResult | { ok: false; reason: "typed_email_mismatch" };

/**
 * Relay path: the login typed on /login must be the Moodle profile email or the Moodle username of the account that
 * actually signed in (Microsoft's login can differ from the profile email). Otherwise someone could sign in with their own Uni-ID and claim an invited or bootstrap address by editing their
 * Moodle profile email. (The manual path has no typed email: there the Moodle profile email is the identity.)
 */
export function admitRelayIdentity(
  db: Db,
  resolved: ResolvedIdentity,
  typedEmail: string,
  inviteToken?: string | null,
  now: Date = new Date(),
): RelayAdmitResult {
  const typed = normalizeEmail(typedEmail);
  if (!identityLogins(resolved.identity).includes(typed)) {
    audit(db, { actorId: null, action: "auth.refused", target: `email:${typed}`, meta: { reason: "typed_email_mismatch", moodleUserId: resolved.identity.moodleUserId } }, now);
    return { ok: false, reason: "typed_email_mismatch" };
  }
  return admitResolved(db, resolved, inviteToken, "relay", now);
}
