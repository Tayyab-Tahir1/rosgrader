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
