import { randomBytes } from "node:crypto";
import { CommandQueue } from "./commands";
import type { Credentials, ProgressState } from "./driver";
import { type ErrorCode, messageFor, RelayError } from "./errors";
import { type GuidedAction, isTextKind, MAX_VALUE_CHARS } from "./guided";
import { emailTag, type Logger } from "./logger";
import { isMethodType, type MethodType } from "./methods";
import { SlidingWindowLimiter } from "./rate-limit";
import type { LaunchToken } from "./token";

export type AttemptState =
  | ProgressState
  | { state: "done"; token: string; privateToken?: string }
  | { state: "done"; consumed: true }
  | { state: "error"; code: ErrorCode; message: string };

export interface AttemptView {
  attemptId: string;
  createdAt: string;
  expiresAt: string;
  status: AttemptState;
}

/** Runs one login (browser + driver) and closes everything it opened before settling. */
export type AttemptRunner = (
  creds: Credentials,
  io: { commands: CommandQueue; signal: AbortSignal; emit(state: ProgressState): void; trace(event: string, fields?: Record<string, unknown>): void },
) => Promise<LaunchToken>;

export interface AttemptLimits {
  attemptTimeoutMs: number;
  maxConcurrent: number;
  /** Attempts per email per `emailWindowMs` (short: a known user can't be locked out for long). */
  perEmail: number;
  emailWindowMs: number;
  /** Attempts overall per `windowMs`. */
  global: number;
  windowMs: number;
  /** Finished attempts stay readable this long, then are forgotten. */
  retainMs: number;
  /** Least time between two user actions on a guided step. */
  guidedGapMs: number;
  /** Each accepted guided action keeps the attempt alive at least this much longer… */
  guidedExtendMs: number;
  /** …but never past this long after it started (the web attempt cookie lives 240 s: keep this at or below it). */
  guidedMaxMs: number;
}

export const DEFAULT_LIMITS: AttemptLimits = {
  attemptTimeoutMs: 3 * 60_000,
  maxConcurrent: 2,
  perEmail: 5,
  emailWindowMs: 5 * 60_000,
  global: 20,
  windowMs: 15 * 60_000,
  retainMs: 5 * 60_000,
  guidedGapMs: 1000,
  guidedExtendMs: 60_000,
  guidedMaxMs: 4 * 60_000,
};

export type CreateResult =
  | { ok: true; attemptId: string }
  | { ok: false; code: "rate_limited" | "busy" | "invalid"; retryAfterSec?: number };

export type CommandResult = "accepted" | "not_found" | "not_waiting" | "invalid" | "stale" | "rate_limited";

interface Attempt {
  id: string;
  createdAt: number;
  expiresAt: number;
  status: AttemptState;
  commands: CommandQueue;
  controller: AbortController;
  running: boolean;
  finishedAt?: number;
  timer?: NodeJS.Timeout;
  lastGuidedAt: number;
  email: string;
  /** A guided action was accepted and has not yet changed the page. */
  pendingAction: boolean;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

/**
 * Owns all attempts: limits, lifecycle, state reads, user commands. The password never leaves the closure
 * handed to the runner; it is registered with the log redactor only while the attempt runs.
 */
export class AttemptManager {
  private readonly attempts = new Map<string, Attempt>();
  private readonly perEmail: SlidingWindowLimiter;
  private readonly global: SlidingWindowLimiter;
  private readonly sweeper: NodeJS.Timeout;

  constructor(
    private readonly runner: AttemptRunner,
    private readonly log: Logger,
    private readonly limits: AttemptLimits = DEFAULT_LIMITS,
  ) {
    this.perEmail = new SlidingWindowLimiter(limits.perEmail, limits.emailWindowMs);
    this.global = new SlidingWindowLimiter(limits.global, limits.windowMs);
    this.sweeper = setInterval(() => this.sweep(), Math.min(limits.retainMs, 30_000));
    this.sweeper.unref();
  }

  running(): number {
    let n = 0;
    for (const attempt of this.attempts.values()) if (attempt.running) n += 1;
    return n;
  }

  /** `preferredMethod` is the type this browser picked last time; anything that is not a known type is ignored. */
  create(emailInput: unknown, passwordInput: unknown, options: { preferredMethod?: unknown } = {}, now = Date.now()): CreateResult {
    if (typeof emailInput !== "string" || typeof passwordInput !== "string") return { ok: false, code: "invalid" };
    const email = emailInput.trim().toLowerCase();
    if (!EMAIL.test(email) || passwordInput.length === 0 || passwordInput.length > 256) return { ok: false, code: "invalid" };
    const tag = emailTag(email);
    const retryAfter = Math.max(this.perEmail.retryAfter(email, now), this.global.retryAfter("*", now));
    if (retryAfter > 0) {
      this.log.warn("attempt.rate_limited", { email: tag, retryAfterSec: retryAfter });
      return { ok: false, code: "rate_limited", retryAfterSec: retryAfter };
    }
    // One running attempt per email: a new start replaces the old one (as in the web app), so nobody holds two slots.
    for (const [oldId, old] of this.attempts) if (old.running && old.email === email) this.cancel(oldId);
    if (this.running() >= this.limits.maxConcurrent) {
      this.log.warn("attempt.busy", { running: this.running() });
      return { ok: false, code: "busy", retryAfterSec: 10 };
    }
    this.perEmail.record(email, now);
    this.global.record("*", now);

    const id = randomBytes(18).toString("base64url");
    const attempt: Attempt = {
      id,
      createdAt: now,
      expiresAt: now + this.limits.attemptTimeoutMs,
      status: { state: "starting" },
      commands: new CommandQueue(),
      controller: new AbortController(),
      running: true,
      lastGuidedAt: 0,
      email,
      pendingAction: false,
    };
    this.attempts.set(id, attempt);
    this.log.info("attempt.start", { attempt: id, email: tag });
    this.start(attempt, email, passwordInput, isMethodType(options.preferredMethod) ? options.preferredMethod : undefined);
    return { ok: true, attemptId: id };
  }

  private start(attempt: Attempt, email: string, secret: string, preferredMethod: Credentials["preferredMethod"]): void {
    let password: string | null = secret;
    this.log.redactor.add(secret);
    const creds: Credentials = {
      email,
      ...(preferredMethod ? { preferredMethod } : {}),
      takePassword: () => {
        const value = password ?? "";
        password = null;
        return value;
      },
    };
    attempt.timer = setTimeout(() => attempt.controller.abort(new RelayError("timeout")), this.limits.attemptTimeoutMs);
    const io = {
      commands: attempt.commands,
      signal: attempt.controller.signal,
      emit: (state: ProgressState) => {
        if (!attempt.running) return;
        const previous = attempt.status;
        attempt.status = state;
        const pageChanged = previous.state === "guided_step" && (state.state !== "guided_step" || state.step.id !== previous.step.id);
        if (attempt.pendingAction && pageChanged) {
          attempt.pendingAction = false;
          this.extend(attempt, Date.now());
        }
        this.log.info("attempt.state", { attempt: attempt.id, state: state.state });
      },
      trace: (event: string, fields: Record<string, unknown> = {}) => this.log.info(`driver.${event}`, { attempt: attempt.id, ...fields }),
    };
    // Settles exactly once, even if the runner ignores the abort signal.
    const hardStop = new Promise<never>((_, reject) => {
      const onAbort = () => setTimeout(() => reject(attempt.controller.signal.reason), 15_000).unref();
      attempt.controller.signal.addEventListener("abort", onAbort, { once: true });
    });
    Promise.race([this.runner(creds, io), hardStop])
      .then((token) => {
        attempt.status = { state: "done", ...token };
        this.log.info("attempt.done", { attempt: attempt.id, privateToken: Boolean(token.privateToken) });
      })
      .catch((error: unknown) => {
        const failure = attempt.controller.signal.aborted && attempt.controller.signal.reason instanceof RelayError
          ? attempt.controller.signal.reason
          : error instanceof RelayError
            ? error
            : new RelayError("internal");
        attempt.status = { state: "error", code: failure.code, message: messageFor(failure.code) };
        const name = error instanceof Error ? error.name : typeof error;
        this.log.warn("attempt.error", { attempt: attempt.id, code: failure.code, detail: failure.detail, cause: name });
      })
      .finally(() => {
        clearTimeout(attempt.timer);
        attempt.running = false;
        attempt.finishedAt = Date.now();
        attempt.commands.clear();
        password = null;
        this.log.redactor.remove(secret);
      });
  }

  /**
   * Current state. A `done` token is handed out once; later reads say `consumed`. A guided step's screenshot is
   * left out when the reader says it already has that step (`seenStep`): it is sent once per page.
   */
  get(id: string, seenStep?: number): AttemptView | undefined {
    const attempt = this.attempts.get(id);
    if (!attempt) return undefined;
    const status =
      attempt.status.state === "guided_step" && attempt.status.step.id === seenStep
        ? { ...attempt.status, step: { ...attempt.status.step, screenshot: null } }
        : attempt.status;
    const view: AttemptView = {
      attemptId: attempt.id,
      createdAt: new Date(attempt.createdAt).toISOString(),
      expiresAt: new Date(attempt.expiresAt).toISOString(),
      status,
    };
    if (attempt.status.state === "done" && "token" in attempt.status) attempt.status = { state: "done", consumed: true };
    return view;
  }

  submitTotp(id: string, code: unknown): CommandResult {
    const attempt = this.attempts.get(id);
    if (!attempt) return "not_found";
    if (typeof code !== "string" || !/^\d{6,8}$/.test(code.trim())) return "invalid";
    if (!attempt.running || attempt.status.state !== "totp_required") return "not_waiting";
    attempt.commands.push({ type: "totp", code: code.trim() });
    attempt.status = { state: "credentials_sent" };
    return "accepted";
  }

  /**
   * The user picked one of the methods offered in `choose_method`. Any other id is refused and traced (S16). The
   * accepted option's type goes back so the web can remember it for this browser.
   */
  choose(id: string, optionId: unknown): { result: CommandResult; type?: MethodType } {
    const attempt = this.attempts.get(id);
    if (!attempt) return { result: "not_found" };
    const status = attempt.status;
    if (!attempt.running || status.state !== "choose_method") return { result: "not_waiting" };
    const option = typeof optionId === "string" ? status.options.find((o) => o.id === optionId) : undefined;
    if (!option) {
      this.log.warn("attempt.choose_refused", { attempt: id });
      return { result: "invalid" };
    }
    attempt.commands.push({ type: "choose", id: option.id });
    attempt.status = { state: "credentials_sent" };
    this.log.info("attempt.choose", { attempt: id, type: option.type });
    return { result: "accepted", type: option.type };
  }

  useCode(id: string): CommandResult {
    const attempt = this.attempts.get(id);
    if (!attempt) return "not_found";
    if (!attempt.running || (attempt.status.state !== "push_wait" && attempt.status.state !== "mfa_number")) return "not_waiting";
    attempt.commands.push({ type: "use_code" });
    return "accepted";
  }

  /**
   * A user action on the current guided step. Checked here (step number, handle, value) so the driver only sees
   * actions that match what the user was shown; the driver re-checks against the live page.
   */
  guided(id: string, action: GuidedAction, now = Date.now()): CommandResult {
    const attempt = this.attempts.get(id);
    if (!attempt) return "not_found";
    const status = attempt.status;
    if (!attempt.running || status.state !== "guided_step") return "not_waiting";
    const { step, handle, value } = action;
    if (!Number.isInteger(step) || !Number.isInteger(handle)) return "invalid";
    if (step !== status.step.id) return "stale";
    const control = status.step.controls[handle];
    if (!control) return "invalid";
    if (isTextKind(control.kind)) {
      if (typeof value !== "string" || value.length === 0 || value.length > MAX_VALUE_CHARS) return "invalid";
    } else if (value !== undefined) {
      return "invalid";
    }
    if (now - attempt.lastGuidedAt < this.limits.guidedGapMs) return "rate_limited";
    attempt.lastGuidedAt = now;
    attempt.pendingAction = true;
    attempt.commands.push({ type: "guided", action: { step, handle, ...(value !== undefined ? { value } : {}) } });
    this.log.info("attempt.guided_action", { attempt: id, step, kind: control.kind });
    return "accepted";
  }

  /** The user's action changed the page: push the deadline out (never beyond `guidedMaxMs` after the start). */
  private extend(attempt: Attempt, now: number): void {
    const deadline = Math.min(attempt.createdAt + this.limits.guidedMaxMs, Math.max(attempt.expiresAt, now + this.limits.guidedExtendMs));
    if (deadline <= attempt.expiresAt) return;
    attempt.expiresAt = deadline;
    clearTimeout(attempt.timer);
    attempt.timer = setTimeout(() => attempt.controller.abort(new RelayError("timeout")), deadline - now);
  }

  /** Stop and forget an attempt. Returns false when unknown. */
  cancel(id: string): boolean {
    const attempt = this.attempts.get(id);
    if (!attempt) return false;
    if (attempt.running) attempt.controller.abort(new RelayError("cancelled"));
    this.log.info("attempt.cancel", { attempt: id });
    this.attempts.delete(id);
    return true;
  }

  private sweep(now = Date.now()): void {
    for (const [id, attempt] of this.attempts) {
      if (!attempt.running && attempt.finishedAt !== undefined && now - attempt.finishedAt > this.limits.retainMs) {
        this.attempts.delete(id);
      }
    }
  }

  /** Abort everything (shutdown). */
  close(): void {
    clearInterval(this.sweeper);
    for (const attempt of this.attempts.values()) {
      if (attempt.running) attempt.controller.abort(new RelayError("cancelled"));
    }
  }
}
