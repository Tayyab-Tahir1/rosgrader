import { APP_ONLY_KINDS, EMAIL_KINDS, type EmailKind, MANDATORY_MAIL_KINDS, NOTIFY_KINDS, type NotifyKind } from "@/lib/db/notify-kinds";

export { APP_ONLY_KINDS, EMAIL_KINDS, NOTIFY_KINDS };
export type { EmailKind, NotifyKind };

export function isEmailKind(kind: string): kind is EmailKind {
  return (EMAIL_KINDS as readonly string[]).includes(kind);
}

/** Emailed regardless of Profile → Notifications (S33 Moodle access alerts). */
export function isMandatoryMailKind(kind: string): boolean {
  return (MANDATORY_MAIL_KINDS as readonly string[]).includes(kind);
}

export interface EmailKindInfo {
  label: string;
  /** One line under the checkbox in Profile → Notifications. */
  explanation: string;
  /** Only admins can receive it (the profile shows it to admins only). */
  adminOnly: boolean;
}

export const EMAIL_KIND_INFO: Record<EmailKind, EmailKindInfo> = {
  assigned: {
    label: "Students assigned to me",
    explanation: "One email per admin action (Distribute, a move) with the number of new students and the task; automatic distribution sends at most one email per task and day (the app shows the day's total).",
    adminOnly: false,
  },
  resubmitted: {
    label: "Resubmitted or reopened work",
    explanation: "A student allocated to you submitted a new version, or Moodle reopened their submission.",
    adminOnly: false,
  },
  review_returned: {
    label: "The reviewer returned or edited my grade",
    explanation: "With the reviewer's note, or the list of rows they changed.",
    adminOnly: false,
  },
  grade_due: {
    label: "Grading-deadline reminders",
    explanation: "“N students left”: 2 days before the task's grade-by date and on the day, and when an admin sends a reminder.",
    adminOnly: false,
  },
  review_waiting: {
    label: "Grades waiting for my review",
    explanation:
      "Once per task, when every submission is graded (after the due date), or on the grade-by date. Not sent for tasks more than 7 days past their grade-by date.",
    adminOnly: true,
  },
  distribution: {
    label: "Distribution after a deadline",
    explanation:
      "An hour after a task's deadline: what automatic distribution handed out, or — with it off — how many submissions wait to be distributed (then daily for a week while any wait).",
    adminOnly: true,
  },
};

export const KIND_LABEL: Record<NotifyKind, string> = {
  assigned: "Assigned",
  unassigned: "Moved away",
  resubmitted: "Resubmitted",
  review_waiting: "Review",
  review_returned: "Returned",
  grade_due: "Deadline",
  drop_needs_reassign: "Dropped",
  invite_accepted: "New user",
  moodle_access: "Moodle",
  distribution: "Distribution",
};
