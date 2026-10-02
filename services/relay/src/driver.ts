import type { APIRequestContext, Page } from "playwright-core";
import type { Command, CommandQueue } from "./commands";
import { detectPage, type Detection, type PageKind } from "./detect";
import { RelayError } from "./errors";
import { type FoundControl, findControls, markPasswordBox, PASSWORD_BOX_ATTR, subframeHasInput, type GuidedAction, type GuidedStep, isTextKind, MAX_VALUE_CHARS, resolveControl, screenshotBase64, toGuidedControls } from "./guided";
import { approveShape, autoPick, BACK_TEXT, type MethodOption, type MethodType, OTHER_WAY_CANDIDATES, OTHER_WAY_TEXT, otherWayShape, readProofList, relayableOptions } from "./methods";
import { pageSignature } from "./pagetext";
import { MOODLE, MS } from "./selectors";
import { decodeLaunchLink, launchUrl, type LaunchToken, newPassport, normalizeWwwroot, TokenError, tokenLinkFromHtml } from "./token";

/** Intermediate states the driver reports; `done` / `error` are set by the attempt manager. */
export type ProgressState =
  | { state: "starting" }
  | { state: "credentials_sent" }
  | { state: "mfa_number"; number: string }
  | { state: "push_wait" }
  | { state: "totp_required"; retry: boolean; via: "sms" | "app" }
  | { state: "choose_method"; options: MethodOption[] }
  | { state: "call_wait" }
  | { state: "guided_step"; step: GuidedStep };

export interface DriverTiming {
  /** Page re-check interval while waiting. */
  pollMs: number;
  /** A page we already acted on that does not go away within this time is "stuck". */
  stuckMs: number;
  /** An unrecognised page is tolerated this long (redirect chains, slow loads) before the user is shown it. */
  unknownGraceMs: number;
  /** A page the driver already acted on that does not go away within this time is shown to the user. */
  guidedAfterMs?: number;
  /**
   * Longest wait on one MFA page (number match, push, code entry) before the attempt ends as mfa_timeout, so
   * parked attempts can't hold the concurrency slots for the whole attempt limit.
   */
  waitMs: number;
  /** Small random pause before typing/clicking, [min, max] ms. */
  humanDelayMs: readonly [number, number];
  /** Per navigation / request timeout. */
  navTimeoutMs: number;
}

export const PRODUCTION_TIMING: DriverTiming = {
  pollMs: 400,
  stuckMs: 20_000,
  unknownGraceMs: 20_000,
  waitMs: 60_000,
  humanDelayMs: [350, 1100],
  navTimeoutMs: 30_000,
};

export interface Credentials {
  email: string;
  /** Returns the password once and forgets it; later calls return "". */
  takePassword(): string;
  /** The method type this browser picked last time (S16): chosen automatically when Microsoft offers it. */
  preferredMethod?: MethodType;
}

export interface DriverDeps {
  page: Page;
  /** The browser context's request API: shares the context's cookies (the logged-in Moodle session). */
  request: APIRequestContext;
  wwwroot: string;
  /** Origins where the email and password may be typed (Microsoft Entra, federated IdPs). */
  idpOrigins: readonly string[];
  timing: DriverTiming;
  commands: CommandQueue;
  signal: AbortSignal;
  emit(state: ProgressState): void;
  /** Non-sensitive trace (page kinds, actions). */
  trace(event: string, fields?: Record<string, unknown>): void;
  /** True once the browser refused a main-frame navigation to an origin outside the allow-list. */
  navigationBlocked?: () => boolean;
  /** RELAY_TRACE_PROOFS: trace the structure (tags, ids, roles, data-values; never text) of the proof list and other-way link. */
  traceProofs?: boolean;
  random?: () => number;
}

const MAX_TOTP_TRIES = 3;
const APPROVAL_WAIT: ReadonlySet<PageKind> = new Set(["push", "number_match"]);
/** How many times each actionable page may be acted on before it counts as stuck. */
const ACTION_BUDGET: Partial<Record<PageKind, number>> = {
  email: 1,
  password: 1,
  kmsi: 2,
  account_picker: 1,
  proof_choice: 3,
};

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

const NET_ERROR = /net::ERR_[A-Z0-9_]+/;

/**
 * The `detail` of a failed first navigation to Moodle: the Chromium error code (e.g. `net::ERR_INTERNET_DISCONNECTED`)
 * or `timeout`, so an operator can tell a DNS failure from a refused connection. Only the code is kept: the error
 * message also carries the URL, which must never reach a log.
 */
export function navigationFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const code = NET_ERROR.exec(message)?.[0];
  if (code) return `moodle_unreachable (${code})`;
  if (error instanceof Error && error.name === "TimeoutError") return "moodle_unreachable (timeout)";
  return "moodle_unreachable";
}

/**
 * The login state machine: page detection → action or state → next poll. One instance per attempt.
 * Flow: Moodle /auth/oidc → Microsoft (email, password, MFA, "Stay signed in?") → back on Moodle →
 * launch.php → `moodlemobile://token=…`.
 */
export class LoginDriver {
  private readonly acted = new Map<PageKind, number>();
  private current: { kind: PageKind; since: number } = { kind: "unknown", since: Date.now() };
  private lastLogged = "";
  /** The step the user currently sees: its number, the page signature and the controls as found (raw labels). */
  private guided: { id: number; signature: string; found: FoundControl[] } | null = null;
  private guidedThisRound = false;
  /** When the user last acted on a guided step (or when guided steps began): bounds how long one can be parked. */
  private guidedIdleSince = 0;
  private stepCounter = 0;
  private lastEmitted = "";
  private preferCode = false;
  private totpPending = false;
  private totpTries = 0;
  /** The passkey page's "other ways to sign in": clicked at most once per attempt, then left behind. */
  private otherWay: "unused" | "clicked" | "left" = "unused";
  /** Which control left the passkey page: Microsoft's other way, or (new UI, no other way) its Back button. */
  private otherWayVia: "link" | "back" = "link";
  private approveTraced = false;
  /** Options shown to the user in `choose_method`, while the proof list is on screen. */
  private offered: MethodOption[] | null = null;
  /** An option was clicked and the proof list has not gone away yet. */
  private pickPending = false;
  private codeVia: "sms" | "app" = "app";
  private preferred: MethodType | undefined;
  private readonly moodleOrigin: string;

  constructor(private readonly deps: DriverDeps) {
    this.moodleOrigin = new URL(normalizeWwwroot(deps.wwwroot)).origin;
  }

  async run(creds: Credentials): Promise<LaunchToken> {
    const { page, timing } = this.deps;
    this.emit({ state: "starting" });
    this.preferred = creds.preferredMethod;
    page.setDefaultTimeout(timing.navTimeoutMs);
    try {
      await page.goto(`${normalizeWwwroot(this.deps.wwwroot)}${MOODLE.oidcStart}`, { waitUntil: "domcontentloaded" });
    } catch (error) {
      this.checkAborted();
      this.checkNavigation();
      throw new RelayError("moodle_error", navigationFailure(error));
    }
    for (;;) {
      this.checkAborted();
      this.checkNavigation();
      const detection = await detectPage(page, this.moodleOrigin);
      this.observe(detection);
      this.guidedThisRound = false;
      const token = await this.step(detection, creds);
      if (token) return token;
      this.leaveGuidedStep();
      const command = await this.deps.commands.next(timing.pollMs, this.deps.signal);
      if (command) await this.handleCommand(command, detection);
    }
  }

  private checkAborted(): void {
    const { signal } = this.deps;
    if (!signal.aborted) return;
    throw signal.reason instanceof RelayError ? signal.reason : new RelayError("cancelled");
  }

  /** A navigation to a foreign origin was aborted: the sign-in cannot go on, and nothing from there was loaded. */
  private checkNavigation(): void {
    if (this.deps.navigationBlocked?.()) throw new RelayError("interaction_required", "untrusted_origin");
  }

  private observe(detection: Detection): void {
    if (detection.kind !== this.current.kind) {
      if (this.current.kind === "proof_choice") {
        this.offered = null;
        this.pickPending = false;
      }
      if (this.current.kind === "passkey" && this.otherWay === "clicked" && detection.kind !== "unknown") {
        this.otherWay = "left";
        this.deps.trace("after_other_way", { via: this.otherWayVia, kind: detection.kind });
      }
      // Push and number match on the same Microsoft page (a number shown or not from one poll to the next) are one
      // wait: switching between them keeps the idle timer running.
      const sameWait = APPROVAL_WAIT.has(this.current.kind) && APPROVAL_WAIT.has(detection.kind);
      this.current = { kind: detection.kind, since: sameWait ? this.current.since : Date.now() };
    }
    const signature = `${detection.kind}|${detection.text ? pageSignature(detection.text) : ""}`;
    if (signature === this.lastLogged) return;
    this.lastLogged = signature;
    const { text } = detection;
    this.deps.trace("page", {
      kind: detection.kind,
      origin: detection.origin,
      ...(detection.inputs ? { inputs: detection.inputs, inputTypes: detection.inputTypes } : {}),
      ...(text ? { title: text.title, headings: text.headings, actions: text.actions } : {}),
    });
  }

  private stuckFor(): number {
    return Date.now() - this.current.since;
  }

  private emit(state: ProgressState): void {
    const key = JSON.stringify(state);
    if (key === this.lastEmitted) return;
    this.lastEmitted = key;
    this.deps.emit(state);
  }

  /** True (and counts it) while the page's action budget lasts. */
  private mayAct(kind: PageKind): boolean {
    const used = this.acted.get(kind) ?? 0;
    if (used >= (ACTION_BUDGET[kind] ?? 0)) return false;
    this.acted.set(kind, used + 1);
    return true;
  }

  private failIfStuck(kind: PageKind, limit = this.deps.timing.stuckMs): void {
    if (this.stuckFor() > limit) throw new RelayError("interaction_required", `stuck:${kind}`);
  }

  private async pause(): Promise<void> {
    const [min, max] = this.deps.timing.humanDelayMs;
    const r = (this.deps.random ?? Math.random)();
    await sleep(Math.round(min + (max - min) * r), this.deps.signal);
    this.checkAborted();
  }

  private assertIdp(detection: Detection): void {
    if (!this.deps.idpOrigins.includes(detection.origin)) {
      throw new RelayError("interaction_required", "untrusted_origin");
    }
  }

  private async first(selectors: readonly string[]) {
    for (const selector of selectors) {
      const locator = this.deps.page.locator(selector).filter({ visible: true }).first();
      if (await locator.isVisible().catch(() => false)) return locator;
    }
    return null;
  }

  /** A password box that is on screen, enabled and has a real size (not a placeholder shell). */
  private async passwordBoxUsable(): Promise<boolean> {
    const box = await this.first(MS.passwordInput);
    if (!box) return false;
    if (!(await box.isEditable().catch(() => false))) return false;
    const size = await box.boundingBox().catch(() => null);
    return size !== null && size.width > 0 && size.height > 0;
  }

  private async click(selectors: readonly string[]): Promise<boolean> {
    const target = await this.first(selectors);
    if (!target) return false;
    await this.pause();
    await target.click();
    return true;
  }

  private async type(selectors: readonly string[], value: string, secret = false): Promise<void> {
    const target = await this.first(selectors);
    if (!target) throw new RelayError("interaction_required", "input_missing");
    await this.pause();
    // The password box is marked before it is filled: it is then never listed in a guided step and always painted
    // over in its screenshot, even if the page later turns it into a plain text box.
    if (secret) await markPasswordBox(target);
    await target.fill(value);
  }

  /** Act on one detected page. Returns the token when the flow is complete. */
  private async step(detection: Detection, creds: Credentials): Promise<LaunchToken | null> {
    const kind = detection.kind;
    switch (kind) {
      case "bad_username":
      case "bad_password":
        throw new RelayError("bad_credentials", kind);
      case "mfa_denied":
        throw new RelayError("mfa_denied");
      case "mfa_timeout":
        throw new RelayError("mfa_timeout");
      case "proof_up":
      case "blocked":
      case "ms_error":
        throw new RelayError("interaction_required", kind);
      case "passkey":
        return this.onPasskey(detection);
      case "moodle_error":
        throw new RelayError("moodle_error", "error_page");
      case "moodle_login":
        throw new RelayError("moodle_error", "login_page");
      case "moodle_home":
        return this.fetchToken();
      case "moodle_oidc":
        this.failIfStuck(kind, this.deps.timing.unknownGraceMs);
        return null;
      case "unknown":
        if (this.guidable(detection)) return this.stuckFor() > this.guidedAfterMs() ? this.guide(detection) : null;
        if (this.stuckFor() > this.deps.timing.unknownGraceMs) throw new RelayError("interaction_required", "unexpected_page");
        return null;
      case "email":
        if (!this.mayAct(kind)) return this.stuckGuided(kind, detection);
        this.assertIdp(detection);
        await this.type(MS.emailInput, creds.email);
        // The combined first page also asks for the password: fill it too when the box can really be typed into.
        if (await this.passwordBoxUsable()) {
          this.mayAct("password");
          await this.type(MS.passwordInput, creds.takePassword(), true);
          await this.click(MS.submit);
          this.emit({ state: "credentials_sent" });
          return null;
        }
        await this.click(MS.submit);
        return null;
      case "password":
        if (!this.mayAct(kind)) return this.stuckGuided(kind, detection);
        this.assertIdp(detection);
        await this.type(MS.passwordInput, creds.takePassword(), true);
        await this.click(MS.submit);
        this.emit({ state: "credentials_sent" });
        return null;
      case "kmsi":
        if (!this.mayAct(kind)) return this.stuckGuided(kind, detection);
        if (!(await this.click(MS.kmsiNo)) && !(await this.click(MS.submit))) throw new RelayError("interaction_required", "kmsi");
        return null;
      case "account_picker":
        if (!this.mayAct(kind)) return this.stuckGuided(kind, detection);
        if (!(await this.click(MS.otherAccountTile))) throw new RelayError("interaction_required", "account_picker");
        return null;
      case "proof_choice":
        return this.onProofChoice(detection);
      case "call":
        this.failIfIdle(kind);
        this.emit({ state: "call_wait" });
        return null;
      case "number_match":
        // Only a number shown on a trusted identity-provider page goes to the user.
        this.assertIdp(detection);
        await this.traceApprovePage(detection);
        this.failIfIdle(kind);
        this.emit({ state: "mfa_number", number: detection.number ?? "" });
        return null;
      case "push":
        await this.traceApprovePage(detection);
        this.failIfIdle(kind);
        this.emit({ state: "push_wait" });
        return null;
      case "totp":
        return this.onTotpPage(detection);
    }
  }

  /** Waiting on the user (MFA pages): bounded by `waitMs` so a parked attempt frees its slot. */
  private failIfIdle(kind: PageKind): void {
    if (this.stuckFor() > this.deps.timing.waitMs) throw new RelayError("mfa_timeout", `idle:${kind}`);
  }

  private stuck(kind: PageKind): null {
    this.failIfStuck(kind);
    return null;
  }

  /** A page we already acted on that does not go away: show it to the user instead of failing (when we may). */
  private async stuckGuided(kind: PageKind, detection: Detection): Promise<null> {
    if (!this.guidable(detection)) return this.stuck(kind);
    return this.stuckFor() > this.deps.timing.stuckMs ? this.guide(detection) : null;
  }

  private guidedAfterMs(): number {
    return this.deps.timing.guidedAfterMs ?? Math.min(this.deps.timing.unknownGraceMs, 4000);
  }

  private allowedOrigins(): string[] {
    return [...this.deps.idpOrigins, this.moodleOrigin];
  }

  /** Guided steps are only offered on pages of origins the relay already trusts. */
  private guidable(detection: Detection): boolean {
    return this.allowedOrigins().includes(detection.origin);
  }

  /** Show the page: screenshot (password boxes painted over), masked text and numbered controls. Once per page. */
  private async guide(detection: Detection): Promise<null> {
    if (!this.guided && !this.guidedThisRound) this.guidedIdleSince = Date.now();
    this.guidedThisRound = true;
    if (Date.now() - this.guidedIdleSince > this.deps.timing.waitMs) throw new RelayError("mfa_timeout", "idle:guided");
    const text = detection.text;
    const signature = text ? pageSignature(text) : detection.kind;
    if (this.guided?.signature === signature) return null;
    if (await subframeHasInput(this.deps.page)) throw new RelayError("interaction_required", "frame_input");
    const found = await findControls(this.deps.page, this.allowedOrigins());
    const screenshot = await screenshotBase64(this.deps.page);
    const id = ++this.stepCounter;
    this.guided = { id, signature, found };
    const headings = text?.headings ?? [];
    this.deps.trace("guided_step", { step: id, kind: detection.kind, headings, controls: found.length });
    this.emit({
      state: "guided_step",
      step: { id, title: text?.title ?? "", headings, actions: text?.actions ?? [], controls: toGuidedControls(found), screenshot },
    });
    return null;
  }

  /** The page moved on to something the driver handles itself: drop the step (and its screenshot) from the status. */
  private leaveGuidedStep(): void {
    if (!this.guided || this.guidedThisRound) return;
    this.guided = null;
    this.emit({ state: "credentials_sent" });
  }

  /** Perform one user action on the current step. Silently ignored when the step or control is no longer there. */
  private async performGuided(action: GuidedAction): Promise<void> {
    this.guidedIdleSince = Date.now();
    const step = this.guided;
    const control = step && step.id === action.step ? step.found[action.handle] : undefined;
    if (!step || !control) return void this.deps.trace("guided_stale");
    const origins = this.allowedOrigins();
    try {
      if (!origins.includes(new URL(this.deps.page.url()).origin)) return void this.deps.trace("guided_refused", { why: "origin" });
      const element = await resolveControl(this.deps.page, origins, action.handle, step.found);
      if (!element) return void this.deps.trace("guided_stale");
      const unsafe = await element.evaluate((node, attr) => (node as HTMLInputElement).type === "password" || (node as Element).hasAttribute(attr), PASSWORD_BOX_ATTR);
      if (unsafe) return void this.deps.trace("guided_refused", { why: "password" });
      if (isTextKind(control.kind)) {
        const value = action.value ?? "";
        if (value.length > MAX_VALUE_CHARS) return;
        await element.fill(value);
        await element.press("Enter");
      } else {
        await element.click();
      }
      this.deps.trace("guided_action", { step: step.id, kind: control.kind });
    } catch {
      this.checkAborted();
      this.deps.trace("guided_action_failed", { step: step.id, kind: control.kind });
    }
  }

  /**
   * A passkey can't be relayed: take Microsoft's "other ways to sign in" once (S16). Without one, or when it leads
   * back to a passkey page, nothing of the page goes back: the web app hands the user over or explains (S14/S16).
   */
  private async onPasskey(detection: Detection): Promise<null> {
    if (this.otherWay === "left") throw new RelayError("needs_browser", "passkey_loop");
    if (this.otherWay === "clicked") {
      if (this.stuckFor() > this.guidedAfterMs()) throw new RelayError("needs_browser", "passkey_loop");
      return null;
    }
    this.otherWay = "clicked";
    if (this.deps.traceProofs) this.deps.trace("other_way_shape", { candidates: await otherWayShape(this.deps.page).catch(() => []) });
    this.assertIdp(detection);
    if (await this.clickOtherWay()) {
      this.otherWayVia = "link";
    } else if (await this.clickBack()) {
      // New UI: no other way on the passkey page, but its Back button leads to the other methods (live 2026-10-02).
      this.otherWayVia = "back";
    } else {
      throw new RelayError("needs_browser", "passkey");
    }
    this.current = { kind: "passkey", since: Date.now() };
    this.deps.trace("other_way", { via: this.otherWayVia });
    return null;
  }

  private async clickBack(): Promise<boolean> {
    if (await this.click(MS.back)) return true;
    const button = this.deps.page.locator('button, [role="button"], input[type="button"]').filter({ hasText: BACK_TEXT, visible: true }).first();
    if (!(await button.isVisible().catch(() => false))) return false;
    await this.pause();
    await button.click();
    return true;
  }

  /** RELAY_TRACE_PROOFS, new-UI "Approve sign in" page: its structure, once per attempt. */
  private async traceApprovePage(detection: Detection): Promise<void> {
    if (!this.deps.traceProofs || !detection.approveUi || this.approveTraced) return;
    this.approveTraced = true;
    const shape = await approveShape(this.deps.page).catch(() => null);
    this.deps.trace("approve_shape", shape ? { ...shape } : { failed: true });
  }

  private async clickOtherWay(): Promise<boolean> {
    if (await this.click(MS.otherWay)) return true;
    const link = this.deps.page.locator(OTHER_WAY_CANDIDATES).filter({ hasText: OTHER_WAY_TEXT, visible: true }).first();
    if (!(await link.isVisible().catch(() => false))) return false;
    await this.pause();
    await link.click();
    return true;
  }

  /** "Verify your identity": pick the remembered or only relayable method, else let the user choose (S16). */
  private async onProofChoice(detection: Detection): Promise<null> {
    if (this.pickPending) return this.stuck("proof_choice");
    if (this.offered) {
      this.failIfIdle("proof_choice");
      return null;
    }
    let list;
    try {
      list = await readProofList(this.deps.page);
    } catch {
      this.checkAborted();
      return null;
    }
    if (this.deps.traceProofs) this.deps.trace("proofs_shape", list.shape);
    const options = relayableOptions(list.options);
    if (options.length === 0) throw new RelayError("needs_browser", "no_relayable_method");
    const pick = this.preferCode
      ? (options.find((o) => o.type === "app_code") ?? options.find((o) => o.type === "sms"))
      : autoPick(options, this.preferred);
    if (pick) {
      if (!this.mayAct("proof_choice")) return this.stuckGuided("proof_choice", detection);
      await this.pickMethod(pick);
      return null;
    }
    this.offered = options;
    this.current = { kind: "proof_choice", since: Date.now() };
    this.emit({ state: "choose_method", options });
    return null;
  }

  private async pickMethod(option: MethodOption): Promise<void> {
    if (!(await this.click([`${MS.proofList[0]} [data-value="${option.id}"]`, `[data-value="${option.id}"]`]))) {
      throw new RelayError("interaction_required", "proof_option_missing");
    }
    this.codeVia = option.type === "sms" ? "sms" : "app";
    this.offered = null;
    this.pickPending = true;
    this.current = { kind: "proof_choice", since: Date.now() };
    this.deps.trace("method", { type: option.type });
    this.emit({ state: "credentials_sent" });
  }

  private onTotpPage(detection: Detection): null {
    if (this.totpPending) {
      if (!detection.totpError) return this.stuck("totp");
      this.totpPending = false;
      this.totpTries += 1;
      if (this.totpTries >= MAX_TOTP_TRIES) throw new RelayError("mfa_denied", "totp_tries");
      this.current = { kind: "totp", since: Date.now() };
    }
    this.failIfIdle("totp");
    this.emit({ state: "totp_required", retry: this.totpTries > 0, via: detection.viaSms || this.codeVia === "sms" ? "sms" : "app" });
    return null;
  }

  private async handleCommand(command: Command, detection: Detection): Promise<void> {
    if (command.type === "guided") return this.performGuided(command.action);
    if (command.type === "choose") return this.onChoose(command.id, detection);
    if (command.type === "totp") {
      if (detection.kind !== "totp" || this.totpPending || !/^\d{6,8}$/.test(command.code)) return;
      await this.type(MS.totpInput, command.code);
      if (!(await this.click(MS.totpSubmit)) && !(await this.click(MS.submit))) {
        throw new RelayError("interaction_required", "totp_submit");
      }
      this.totpPending = true;
      this.current = { kind: "totp", since: Date.now() };
      this.emit({ state: "credentials_sent" });
      return;
    }
    if (detection.kind === "number_match" || detection.kind === "push") {
      this.preferCode = true;
      this.acted.delete("proof_choice");
      if (!(await this.clickOtherWay())) this.deps.trace("use_code_unavailable");
    }
  }

  /**
   * A choice the attempt manager accepted (its status is now "working"). When the driver can't act on it, the user
   * must not be left waiting: the list shown again → its options are offered again (the dedupe is reset, since the
   * manager no longer shows them); every pick used up → the attempt ends now; the page moved on → its own state follows.
   */
  private async onChoose(id: string, detection: Detection): Promise<void> {
    const option = detection.kind === "proof_choice" ? this.offered?.find((o) => o.id === id) : undefined;
    if (option && this.mayAct("proof_choice")) return this.pickMethod(option);
    this.deps.trace("choose_ignored", { why: option ? "budget" : "stale" });
    if (option) throw new RelayError("interaction_required", "stuck:proof_choice");
    this.lastEmitted = "";
    if (detection.kind === "proof_choice" && this.offered) this.emit({ state: "choose_method", options: this.offered });
  }

  /** launch.php with a fresh passport; the reply's Location (or #launchapp link) carries the token. */
  private async fetchToken(): Promise<LaunchToken> {
    const passport = newPassport();
    this.deps.trace("launch");
    let link: string | null = null;
    try {
      const response = await this.deps.request.get(launchUrl(this.deps.wwwroot, passport), {
        maxRedirects: 0,
        failOnStatusCode: false,
        timeout: this.deps.timing.navTimeoutMs,
      });
      const status = response.status();
      if (status >= 300 && status < 400) link = response.headers()["location"] ?? null;
      else if (status === 200) link = tokenLinkFromHtml(await response.text());
      await response.dispose();
    } catch {
      this.checkAborted();
      throw new RelayError("moodle_error", "launch_failed");
    }
    if (!link || !link.startsWith(`${MOODLE.urlScheme}://`)) throw new RelayError("moodle_error", "launch_no_token");
    try {
      return decodeLaunchLink(link, this.deps.wwwroot, passport);
    } catch (error) {
      throw new RelayError("moodle_error", error instanceof TokenError ? `token_${error.reason}` : "token_invalid");
    }
  }
}
