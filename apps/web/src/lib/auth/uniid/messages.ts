/** User-facing copy for every way a Uni-ID sign-in can end. Safe for client components (no server imports). */

export type LoginErrorCode =
  | "bad_credentials"
  | "mfa_denied"
  | "mfa_timeout"
  | "unsupported_mfa"
  | "interaction_required"
  | "needs_browser"
  | "moodle_error"
  | "timeout"
  | "cancelled"
  | "internal"
  | "rate_limited"
  | "busy"
  | "invalid"
  | "expired"
  | "identity_failed"
  | "relay_unavailable"
  | "not_invited"
  | "typed_email_mismatch"
  | "body_too_large"
  | "password_disabled"
  | "use_microsoft";

/** Where a TalTech user adds or keeps Microsoft Authenticator (S16 self-help, linked top-level from the message). */
export const SECURITY_INFO_URL = "https://mysignins.microsoft.com/security-info";

/** Nothing relayable is left (only a passkey) and Sign in with Microsoft is not configured: what the user can do. */
const PASSKEY_ONLY =
  "Your account only offers a passkey here, which can't be used through ROSGrader. Open mysignins.microsoft.com/security-info, add or keep Microsoft Authenticator (notification), then try again.";

/** Codes that end with the self-help message above. */
export const SELF_HELP_CODES: readonly string[] = ["needs_browser", "unsupported_mfa"];

export const LOGIN_ERRORS: Record<LoginErrorCode, string> = {
  bad_credentials: "That Uni-ID email or password wasn't accepted. Check them and try again.",
  mfa_denied: "The sign-in request was denied in Microsoft Authenticator. If that wasn't you, tell an admin.",
  mfa_timeout: "The Authenticator request wasn't answered in time. Start again and approve it on your phone.",
  unsupported_mfa: PASSKEY_ONLY,
  interaction_required:
    "Microsoft asked for an extra step (for example updating your security info). Finish it at moodle.taltech.ee in your own browser, then try again.",
  needs_browser: PASSKEY_ONLY,
  moodle_error: "Moodle didn't complete the sign-in. Try again in a minute; if it keeps failing, ask an admin.",
  timeout: "The sign-in took too long and was stopped. Please try again.",
  cancelled: "Sign-in cancelled.",
  internal: "The sign-in service hit an unexpected problem. Please try again.",
  rate_limited: "Too many sign-in attempts. Wait a few minutes before trying again.",
  busy: "Other people are signing in right now. Try again in a few seconds.",
  invalid: "Enter your Uni-ID email and password.",
  expired: "This sign-in attempt has expired. Please start again.",
  identity_failed: "Signed in, but your Moodle profile couldn't be read. Try again, or ask an admin.",
  relay_unavailable: "Uni-ID sign-in is unavailable at the moment. Try again shortly.",
  not_invited: "This account isn't set up for ROSGrader. If you should have access, ask an admin to send you an invitation.",
  typed_email_mismatch:
    "You signed in, but your Moodle profile email is not the email you typed. Sign in with the Uni-ID email your ROSGrader invitation is for, or ask an admin.",
  body_too_large: "That request was too large.",
  password_disabled: "Password sign-in is turned off on this server. Use Sign in with Microsoft.",
  use_microsoft: "This Moodle account doesn't match your TalTech sign-in. Use Sign in with Microsoft.",
};

export function loginErrorMessage(code: string, retryAfterSec?: number): string {
  const base = LOGIN_ERRORS[code as LoginErrorCode] ?? LOGIN_ERRORS.internal;
  if (code === "rate_limited" && retryAfterSec) return `${base.replace(/\.$/, "")} (about ${Math.ceil(retryAfterSec / 60)} min).`;
  return base;
}
