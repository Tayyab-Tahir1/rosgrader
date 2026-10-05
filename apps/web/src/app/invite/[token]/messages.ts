import type { AcceptResult } from "@/lib/auth/invites-accept";

/** Why an invitation can't be accepted, in the words the page and the form show. */
export const REFUSED: Record<Exclude<AcceptResult, { ok: true }>["reason"], string> = {
  unknown: "We couldn't find this invitation. Check that you copied the whole link.",
  used: "This invitation has already been used. Each link works once.",
  expired: "This invitation has expired. Ask the admin who invited you for a new link.",
  revoked: "This invitation was withdrawn. Ask an admin for a new link.",
  no_email: "This invitation has no email address. Ask the admin to send you a new one.",
  already_a_user: "An account with this email already exists — sign in instead.",
  // the action words it with the wait (waitText); this is the fallback
  rate_limited: "Too many attempts. Wait a few minutes and try again.",
};
