/** One control of a guided step, as the relay numbers it. The browser names it only by `handle`. */
export interface GuidedControlView {
  handle: number;
  label: string;
  kind: "button" | "link" | "text" | "tel" | "number" | "checkbox";
}

/** A Microsoft page the relay could not handle itself, shown to the user. `screenshot` is null when already sent. */
export interface GuidedStepView {
  id: number;
  title: string;
  headings: string[];
  actions: string[];
  controls: GuidedControlView[];
  screenshot: string | null;
}

/** One verification method Microsoft offers that the relay can pass on (S16). `label` is Microsoft's text, masked. */
export interface MethodOptionView {
  id: string;
  type: "push" | "app_code" | "sms" | "call";
  label: string;
}

/** JSON the /login/relay route handlers send to the browser. Client-safe (types only). */
export type RelayClientView =
  | { state: "idle" }
  | { state: "working"; expiresAt?: string }
  /** `remembered`: this browser has a remembered method (S16), so the page offers to forget it. */
  | { state: "mfa_number"; number: string; expiresAt?: string; remembered?: boolean }
  | { state: "push_wait"; expiresAt?: string; remembered?: boolean }
  | { state: "totp_required"; retry: boolean; via?: "sms" | "app"; expiresAt?: string; remembered?: boolean }
  | { state: "choose_method"; options: MethodOptionView[]; expiresAt?: string; remembered?: boolean }
  | { state: "call_wait"; expiresAt?: string; remembered?: boolean }
  | { state: "guided_step"; step: GuidedStepView; expiresAt?: string }
  | { state: "done"; redirect: string }
  /** Microsoft needs a step the relay can't do: the page posts to /login/microsoft with these (S14 hand-off). */
  | { state: "handoff"; loginHint: string; invite?: string; next?: string }
  | { state: "failed"; code: string; message: string; retryAfterSec?: number; redirect?: string };
