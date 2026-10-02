import type { ConnectResult } from "./connections";

type ConnectRefusal = Exclude<ConnectResult, { ok: true }>["reason"];

/** User-facing copy for a refused Moodle connection. Client-safe. */
export const CONNECT_ERRORS: Record<ConnectRefusal | "browser_only", string> = {
  not_same_person:
    "That Moodle account isn't yours. Connect with your own Uni-ID: the Moodle username or email must be the one your ROSGrader account uses.",
  identity_mismatch: "This Moodle account doesn't match your TalTech sign-in. Use Sign in with Microsoft.",
  moodle_account_taken: "That Moodle account is already linked to another ROSGrader user. Ask another admin to check the users list.",
  not_admin: "Only admins connect Moodle access. Graders never need it.",
  browser_only: "Microsoft asked for a step the relay can't do here (for example a passkey). Use “Paste a Moodle link” below instead.",
};

/**
 * The refusal as the signed-in admin sees it on Admin → Moodle connection. `identity_mismatch` only happens to someone
 * who joined through Microsoft, so it names their own TalTech username (the UPN, rendered as text, never as HTML).
 */
export function connectErrorMessage(reason: ConnectRefusal | "browser_only", user: { username: string }): string {
  if (reason === "identity_mismatch") return `This Moodle account isn't yours: its username must be your TalTech username (${user.username}).`;
  return CONNECT_ERRORS[reason];
}
