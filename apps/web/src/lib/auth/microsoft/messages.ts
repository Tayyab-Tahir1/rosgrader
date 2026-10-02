import type { MicrosoftErrorCode } from "./oidc";

/** User-facing copy for every way Sign in with Microsoft can end without a session. Client-safe. */
export const MS_LOGIN_ERRORS: Record<MicrosoftErrorCode, string> = {
  cancelled: "Sign-in with Microsoft was cancelled.",
  admin_approval: "TalTech needs to approve ROSGrader — admins: see the runbook (docs/runbooks/microsoft-app-registration.md).",
  wrong_tenant: "That Microsoft account isn't a TalTech account. Sign in with your Uni-ID account.",
  expired_state: "That sign-in took too long or was started in another tab. Please try again.",
  invalid_token: "Microsoft's answer couldn't be verified. Please try again; if it keeps happening, tell an admin.",
  failed: "Microsoft didn't complete the sign-in. Please try again.",
  unavailable: "Sign in with Microsoft is unavailable right now. Try again shortly.",
  rate_limited: "Too many sign-in attempts. Wait a few minutes before trying again.",
};

export function microsoftErrorMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(MS_LOGIN_ERRORS, code) ? MS_LOGIN_ERRORS[code as MicrosoftErrorCode] : null;
}
