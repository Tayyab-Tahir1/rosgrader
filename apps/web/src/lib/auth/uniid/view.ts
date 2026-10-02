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

/** JSON the /login/relay route handlers send to the browser. Client-safe (types only). */
export type RelayClientView =
  | { state: "idle" }
  | { state: "working"; expiresAt?: string }
  | { state: "mfa_number"; number: string; expiresAt?: string }
  | { state: "push_wait"; expiresAt?: string }
  | { state: "totp_required"; retry: boolean; expiresAt?: string }
  | { state: "guided_step"; step: GuidedStepView; expiresAt?: string }
  | { state: "done"; redirect: string }
  /** Microsoft needs a step the relay can't do: the page posts to /login/microsoft with these (S14 hand-off). */
  | { state: "handoff"; loginHint: string; invite?: string; next?: string }
  | { state: "failed"; code: string; message: string; retryAfterSec?: number; redirect?: string };
