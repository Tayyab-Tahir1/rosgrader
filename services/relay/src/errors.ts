/** Typed attempt failures. Messages are fixed strings: never interpolate user input or Playwright errors. */
export const ERROR_CODES = [
  "bad_credentials",
  "mfa_denied",
  "mfa_timeout",
  "unsupported_mfa",
  "interaction_required",
  "needs_browser",
  "moodle_error",
  "timeout",
  "cancelled",
  "internal",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

const MESSAGES: Record<ErrorCode, string> = {
  bad_credentials: "The Uni-ID email or password was not accepted.",
  mfa_denied: "The sign-in request was denied in the authenticator.",
  mfa_timeout: "The sign-in request was not approved in time.",
  unsupported_mfa: "Your account uses a verification method the relay cannot relay.",
  interaction_required: "Microsoft asked for a step that has to be done in a normal browser.",
  needs_browser: "Microsoft asked for a step that only the user's own browser can do.",
  moodle_error: "Moodle did not complete the sign-in.",
  timeout: "The sign-in took too long and was stopped.",
  cancelled: "The sign-in was cancelled.",
  internal: "The sign-in relay failed unexpectedly.",
};

export class RelayError extends Error {
  /** `detail` is a short machine tag (e.g. "stuck:email", "unexpected_page"), never user data. */
  constructor(
    readonly code: ErrorCode,
    readonly detail?: string,
  ) {
    super(MESSAGES[code]);
    this.name = "RelayError";
  }
}

export function messageFor(code: ErrorCode): string {
  return MESSAGES[code];
}
