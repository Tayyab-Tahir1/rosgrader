import type { GuidedStepView } from "./view";

/** Typed HTTP client for services/relay (loopback, shared-secret header). Uses fetch only. */

export type RelayErrorCode =
  | "bad_credentials"
  | "mfa_denied"
  | "mfa_timeout"
  | "unsupported_mfa"
  | "interaction_required"
  | "needs_browser"
  | "moodle_error"
  | "timeout"
  | "cancelled"
  | "internal";

export type RelayStatus =
  | { state: "starting" }
  | { state: "credentials_sent" }
  | { state: "mfa_number"; number: string }
  | { state: "push_wait" }
  | { state: "totp_required"; retry: boolean }
  | { state: "guided_step"; step: GuidedStepView }
  | { state: "done"; token: string; privateToken?: string }
  | { state: "done"; consumed: true }
  | { state: "error"; code: RelayErrorCode; message: string };

export interface RelayAttemptView {
  attemptId: string;
  expiresAt: string;
  status: RelayStatus;
}

export type CreateAttemptResult =
  | { ok: true; attemptId: string }
  | { ok: false; error: "rate_limited" | "busy" | "invalid" | "unavailable"; retryAfterSec?: number };

export type CommandResult = "accepted" | "not_found" | "not_waiting" | "invalid" | "stale" | "rate_limited" | "unavailable";

export interface GuidedActionRequest {
  step: number;
  handle: number;
  value?: string;
}

type Fetch = typeof fetch;

export class RelayClient {
  constructor(
    private readonly baseUrl: string,
    private readonly secret: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  private async call(path: string, init: { method: string; json?: unknown }): Promise<Response> {
    return this.fetchImpl(`${this.baseUrl}${path}`, {
      method: init.method,
      headers: { "x-relay-secret": this.secret, ...(init.json !== undefined ? { "content-type": "application/json" } : {}) },
      body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
  }

  async create(email: string, password: string): Promise<CreateAttemptResult> {
    let response: Response;
    try {
      response = await this.call("/attempts", { method: "POST", json: { email, password } });
    } catch {
      return { ok: false, error: "unavailable" };
    }
    const body = (await response.json().catch(() => ({}))) as { attemptId?: string; error?: string; retryAfterSec?: number };
    if (response.status === 201 && body.attemptId) return { ok: true, attemptId: body.attemptId };
    if (response.status === 429) {
      return { ok: false, error: body.error === "busy" ? "busy" : "rate_limited", retryAfterSec: body.retryAfterSec };
    }
    if (response.status === 400) return { ok: false, error: "invalid" };
    return { ok: false, error: "unavailable" };
  }

  /**
   * null when the relay no longer knows the attempt (expired, cancelled, relay restarted). `seenStep`: the guided
   * step the caller already has, whose screenshot the relay then leaves out.
   */
  async get(attemptId: string, seenStep?: number): Promise<RelayAttemptView | null> {
    const query = seenStep === undefined ? "" : `?step=${seenStep}`;
    const response = await this.call(`/attempts/${encodeURIComponent(attemptId)}${query}`, { method: "GET" });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`relay status ${response.status}`);
    return (await response.json()) as RelayAttemptView;
  }

  private async command(path: string, json?: unknown): Promise<CommandResult> {
    try {
      const response = await this.call(path, { method: "POST", json });
      const body = (await response.json().catch(() => ({}))) as { result?: CommandResult };
      return body.result ?? (response.status === 404 ? "not_found" : "unavailable");
    } catch {
      return "unavailable";
    }
  }

  submitTotp(attemptId: string, code: string): Promise<CommandResult> {
    return this.command(`/attempts/${encodeURIComponent(attemptId)}/totp`, { code });
  }

  guided(attemptId: string, action: GuidedActionRequest): Promise<CommandResult> {
    return this.command(`/attempts/${encodeURIComponent(attemptId)}/guided`, action);
  }

  useCode(attemptId: string): Promise<CommandResult> {
    return this.command(`/attempts/${encodeURIComponent(attemptId)}/use-code`);
  }

  async cancel(attemptId: string): Promise<void> {
    await this.call(`/attempts/${encodeURIComponent(attemptId)}`, { method: "DELETE" }).catch(() => undefined);
  }
}
