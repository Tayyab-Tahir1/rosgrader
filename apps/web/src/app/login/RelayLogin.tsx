"use client";

import Link from "next/link";
import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { GuidedStepPanel } from "@/components/auth/GuidedStepPanel";
import { LoginPanel, type LoginState } from "@/components/auth/LoginPanel";
import { PasskeyHelp } from "@/components/auth/MethodViews";
import { loginErrorMessage, SELF_HELP_CODES } from "@/lib/auth/uniid/messages";
import type { RelayClientView } from "@/lib/auth/uniid/view";
import { HandOff } from "./HandOff";
import { MicrosoftButton } from "./MicrosoftButton";

const POLL_MS = 1000;

const noopSubscribe = () => () => {};
/** False during server rendering and before hydration, true once React runs in the browser. */
function useHydrated(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}
const ACTIVE = new Set<RelayClientView["state"]>(["working", "mfa_number", "push_wait", "totp_required", "choose_method", "call_wait", "guided_step"]);

const PANEL_STATE: Record<RelayClientView["state"], LoginState> = {
  idle: "credentials",
  failed: "credentials",
  done: "working",
  handoff: "working",
  working: "working",
  mfa_number: "mfa-number",
  push_wait: "push-wait",
  totp_required: "totp",
  choose_method: "choose-method",
  call_wait: "call-wait",
  guided_step: "guided",
};

async function readView(response: Response): Promise<RelayClientView> {
  try {
    return (await response.json()) as RelayClientView;
  } catch {
    return { state: "failed", code: "relay_unavailable", message: loginErrorMessage("relay_unavailable") };
  }
}

function formatLeft(expiresAt: string | undefined, now: number): string | undefined {
  if (!expiresAt) return undefined;
  const left = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

export interface RelayLoginProps {
  invite?: string;
  next?: string;
  manualHref?: string;
  /** Sign in with Microsoft is configured: offer it below the form (S14). */
  microsoft?: boolean;
  /** "connect": a signed-in admin connects their Moodle access (Admin → Moodle connection); no session is created. */
  mode?: "login" | "connect";
}

/**
 * Real Uni-ID sign-in: email + password go to /login/relay (never stored in the page), then the page polls the
 * relay's state and renders number match, push approval or code entry until the session is created. A step only the
 * user's own browser can do hands the page over to Microsoft (see HandOff).
 */
export function RelayLogin({ invite, next, manualHref, microsoft = false, mode = "login" }: RelayLoginProps) {
  const [view, setView] = useState<RelayClientView>({ state: "idle" });
  const [error, setError] = useState<ReactNode>(null);
  /** "Use a different method next time" was used on this page: hide the link until the server says otherwise. */
  const [forgot, setForgot] = useState(false);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState<string | undefined>(undefined);
  const [polls, setPolls] = useState(0);
  /** The guided step's screenshot: the relay sends it once per step, so it is kept here until the step changes. */
  const [shot, setShot] = useState<{ step: number; data: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const hydrated = useHydrated();

  const apply = useCallback((next: RelayClientView) => {
    if (next.state === "done") {
      setView(next);
      window.location.assign(next.redirect);
      return;
    }
    if (next.state === "failed") {
      if (next.redirect) {
        window.location.assign(next.redirect);
        return;
      }
      // Nothing relayable left (only a passkey) and no hand-off: tell users how to fix it themselves (S16).
      setError(SELF_HELP_CODES.includes(next.code) ? <PasskeyHelp /> : next.message || loginErrorMessage(next.code, next.retryAfterSec));
      setView({ state: "idle" });
      return;
    }
    if (next.state === "guided_step" && next.step.screenshot) setShot({ step: next.step.id, data: next.step.screenshot });
    if (next.state !== "guided_step") setShot(null);
    setView(next);
    setPolls((n) => n + 1);
  }, []);

  // Resume an attempt already running for this browser (e.g. after a reload).
  useEffect(() => {
    let cancelled = false;
    fetch("/login/relay", { cache: "no-store" })
      .then((response) => (response.status === 429 ? null : readView(response)))
      .then((v) => {
        if (!cancelled && v && v.state !== "idle") apply(v);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [apply]);

  const active = ACTIVE.has(view.state);
  // The step this page already has (with its screenshot, when one could be taken): the server leaves it out of the answer.
  const haveStep = view.state === "guided_step" ? view.step.id : undefined;

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const response = await fetch(haveStep === undefined ? "/login/relay" : `/login/relay?step=${haveStep}`, { cache: "no-store" }).catch(() => null);
      if (response?.status === 429) {
        // Polled too fast: keep what is shown and ask again.
        if (!cancelled) setPolls((n) => n + 1);
        return;
      }
      const next = response ? await readView(response) : ({ state: "working" } as RelayClientView);
      if (!cancelled) apply(next);
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, polls, apply, haveStep]);

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  async function post(path: string, body?: unknown): Promise<Response | null> {
    return fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }).catch(() => null);
  }

  async function start(typedEmail: string, password: string, form: HTMLFormElement) {
    setBusy(true);
    setError(null);
    setEmail(typedEmail);
    const response = await post("/login/relay", mode === "connect" ? { email: typedEmail, password, purpose: "connect" } : { email: typedEmail, password, invite, next });
    // The password is not kept anywhere in the page once it has been sent.
    const field = form.elements.namedItem("password");
    if (field instanceof HTMLInputElement) field.value = "";
    setBusy(false);
    if (!response) return apply({ state: "failed", code: "relay_unavailable", message: loginErrorMessage("relay_unavailable") });
    apply(await readView(response));
  }

  async function submitCode(code: string, form: HTMLFormElement) {
    setBusy(true);
    setError(null);
    const response = await post("/login/relay/totp", { code });
    form.reset();
    setBusy(false);
    if (response?.status === 400) return setError("Enter the 6–8 digit code from your authenticator app.");
    if (response?.status === 202) return apply({ state: "working", expiresAt: "expiresAt" in view ? view.expiresAt : undefined });
    setPolls((n) => n + 1);
  }

  async function guidedAction(handle: number, value?: string) {
    if (view.state !== "guided_step") return;
    setBusy(true);
    setError(null);
    const response = await post("/login/relay/guided", { step: view.step.id, handle, ...(value !== undefined ? { value } : {}) });
    setBusy(false);
    if (response?.status === 409) setError("The page changed while you were choosing. Look at the new page and choose again.");
    else if (response?.status === 429) setError("One step a second, please. Try again.");
    else if (response && response.status !== 202) setError("That could not be done. Try again, or cancel and start over.");
    setPolls((n) => n + 1);
  }

  async function switchToCode() {
    setBusy(true);
    await post("/login/relay/use-code");
    setBusy(false);
    apply({ state: "working", expiresAt: "expiresAt" in view ? view.expiresAt : undefined });
  }

  async function choose(id: string) {
    setBusy(true);
    setError(null);
    const response = await post("/login/relay/choose", { id });
    setBusy(false);
    if (response?.status === 202) {
      setForgot(false);
      return apply({ state: "working", expiresAt: "expiresAt" in view ? view.expiresAt : undefined });
    }
    if (response?.status === 400) setError("That option is no longer offered. Choose one of the methods shown.");
    setPolls((n) => n + 1);
  }

  async function forgetMethod() {
    setBusy(true);
    const response = await fetch("/login/relay/method", { method: "DELETE" }).catch(() => null);
    setBusy(false);
    if (response?.status === 204) setForgot(true);
  }

  async function cancel() {
    setBusy(true);
    await fetch("/login/relay", { method: "DELETE" }).catch(() => null);
    setBusy(false);
    setError(null);
    setView({ state: "idle" });
  }

  if (view.state === "handoff") return <HandOff loginHint={view.loginHint} invite={view.invite} next={view.next} />;

  const expiresAt = "expiresAt" in view ? view.expiresAt : undefined;
  const idle = view.state === "idle";
  const alternatives =
    mode === "login" && idle && (microsoft || manualHref) ? (
      <div className="grid gap-2">
        {microsoft && <MicrosoftButton invite={invite} next={next} />}
        {manualHref && (
          <p>
            Trouble signing in with Uni-ID?{" "}
            <Link href={manualHref} className="font-medium text-accent hover:underline">
              Sign in with a Moodle token link instead
            </Link>
            .
          </p>
        )}
      </div>
    ) : undefined;
  return (
    <LoginPanel
      state={PANEL_STATE[view.state]}
      number={view.state === "mfa_number" ? view.number : undefined}
      codeRetry={view.state === "totp_required" && view.retry}
      codeVia={view.state === "totp_required" ? view.via : undefined}
      options={view.state === "choose_method" ? view.options : undefined}
      remembered={!forgot && "remembered" in view && view.remembered === true}
      error={error}
      busy={busy}
      ready={hydrated}
      defaultEmail={email}
      timeLeft={formatLeft(expiresAt, now)}
      onSubmitCredentials={start}
      onSubmitCode={submitCode}
      onCancel={cancel}
      onUseCode={switchToCode}
      onChoose={choose}
      onForgetMethod={forgetMethod}
      guided={
        view.state === "guided_step" ? (
          <GuidedStepPanel step={view.step} screenshot={shot?.step === view.step.id ? shot.data : null} onAction={guidedAction} onCancel={cancel} busy={busy} timeLeft={formatLeft(expiresAt, now)} />
        ) : undefined
      }
      notice={alternatives}
    />
  );
}
