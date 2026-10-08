/**
 * S20 notification kinds — plain constants, safe in client components. These can also go out by email (each person
 * can switch each one off in Profile → Notifications).
 */
export const EMAIL_KINDS = ["assigned", "resubmitted", "review_waiting", "review_returned", "grade_due", "distribution"] as const;
/** Informational kinds: in-app only (no Profile switch). */
export const APP_ONLY_KINDS = ["unassigned", "drop_needs_reassign", "invite_accepted", "moodle_access"] as const;
/** S33: app-only kinds that are also emailed to everyone, with no opt-out (like governance mails). */
export const MANDATORY_MAIL_KINDS = ["moodle_access"] as const;
export const NOTIFY_KINDS = [...EMAIL_KINDS, ...APP_ONLY_KINDS] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];
export type NotifyKind = (typeof NOTIFY_KINDS)[number];

