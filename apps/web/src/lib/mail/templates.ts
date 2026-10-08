import { z } from "zod";
import { MAKER } from "@/components/brand/MakerCredit";

/** Data each mail template needs. Validated when a mail is queued and again when it is rendered. */
const iso = z.string().datetime();

export const TEMPLATES = {
  invite: z.object({
    link: z.string().url(),
    courseName: z.string().nullable(),
    inviterName: z.string(),
    role: z.enum(["admin", "grader"]),
    expiresAt: iso,
    /** S33: the address they will sign in with (optional, so mails queued before S33 stay valid). */
    email: z.string().optional(),
  }),
  /** S33: a one-time link to create a password (setup) or choose a new one (reset). */
  password_link: z.object({
    link: z.string().url(),
    purpose: z.enum(["setup", "reset"]),
    email: z.string(),
    expiresAt: iso,
    /** The admin who sent it; null when the person asked for it. */
    actorName: z.string().nullable(),
  }),
  /** S33: a change to how the person signs in. */
  security_notice: z.object({
    event: z.enum(["password_created", "password_changed", "twostep_on", "twostep_off", "twostep_reset", "twostep_failed"]),
    actorName: z.string().nullable(),
    link: z.string().url(),
  }),
  /** S33: to the other admins when the senior admin resets an admin's two-step. */
  admin_twostep_reset: z.object({
    actorName: z.string(),
    targetName: z.string(),
    link: z.string().url(),
  }),
  /** S33: Moodle access alerts to admins (mandatory, like governance mails). */
  moodle_access: z.object({
    kind: z.enum(["expired", "stopped", "reminder", "aging"]),
    link: z.string().url(),
    /** For `aging`: when the Moodle key expires, and whether that date is estimated or as Moodle shows it. */
    expiresBy: iso.optional(),
    estimated: z.boolean().optional(),
  }),
  governance_opened: z.object({
    proposalId: z.number().int(),
    proposerName: z.string(),
    targetName: z.string(),
    action: z.enum(["remove", "demote"]),
    expiresAt: iso,
    link: z.string().url(),
  }),
  governance_decided: z.object({
    proposalId: z.number().int(),
    targetName: z.string(),
    action: z.enum(["remove", "demote"]),
    outcome: z.enum(["passed", "rejected", "expired", "cancelled"]),
    link: z.string().url(),
  }),
  admin_upn_set: z.object({
    actorName: z.string(),
    targetName: z.string(),
    upn: z.string(),
    link: z.string().url(),
  }),
  grading_reminder: z.object({
    taskTitle: z.string(),
    courseName: z.string(),
    remaining: z.number().int().min(1),
    link: z.string().url(),
  }),
  reviewer_assigned: z.object({
    courseName: z.string(),
    assignedByName: z.string(),
    link: z.string().url(),
  }),
  /** Student code only: mail never carries a student's name. */
  review_returned: z.object({
    studentCode: z.string(),
    taskTitle: z.string(),
    reviewerName: z.string(),
    note: z.string(),
    link: z.string().url(),
  }),
  review_edited: z.object({
    studentCode: z.string(),
    taskTitle: z.string(),
    reviewerName: z.string(),
    /** One line per changed row ("Wheel layout — Wheels are coaxial: No → Yes"), at most 20. */
    changes: z.array(z.string()).max(20),
    link: z.string().url(),
  }),
  review_digest: z.object({
    courseName: z.string(),
    count: z.number().int().min(1),
    link: z.string().url(),
  }),
  /** S20 notifications: students are identified by code only, never by name or email. */
  students_assigned: z.object({
    taskTitle: z.string(),
    courseName: z.string(),
    count: z.number().int().min(1),
    gradeBy: iso.nullable(),
    link: z.string().url(),
    /** S37: handed out by automatic distribution (optional, so mails queued before S37 stay valid). */
    automatic: z.boolean().optional(),
  }),
  /** S37: to admins an hour after a task's deadline (automatic summary, or the manual "ready to distribute" reminder). */
  distribution_status: z.object({
    taskTitle: z.string(),
    courseName: z.string(),
    mode: z.enum(["automatic", "manual"]),
    /** Students allocated on the task now. */
    allocated: z.number().int().min(0),
    /** Submitted, never assigned (what Distribute / Distribute new would hand out). */
    ready: z.number().int().min(0),
    /** Extensions still running. */
    waiting: z.number().int().min(0),
    /** Dropped students and students held by deactivated users: an admin picks their grader. */
    needsAdmin: z.number().int().min(0),
    link: z.string().url(),
  }),
  submission_resubmitted: z.object({
    studentCode: z.string(),
    taskTitle: z.string(),
    reopened: z.boolean(),
    link: z.string().url(),
  }),
  review_waiting: z.object({
    taskTitle: z.string(),
    courseName: z.string(),
    reason: z.enum(["complete", "grade_by"]),
    waiting: z.number().int().min(0),
    notGraded: z.number().int().min(0),
    /** "Grader A: 3" lines for the grade-by message, at most 20. */
    byGrader: z.array(z.string()).max(20),
    link: z.string().url(),
  }),
  grade_due: z.object({
    taskTitle: z.string(),
    courseName: z.string(),
    remaining: z.number().int().min(1),
    gradeBy: iso,
    stage: z.enum(["soon", "today"]),
    link: z.string().url(),
  }),
} as const;

export type TemplateName = keyof typeof TEMPLATES;
export type TemplateData<T extends TemplateName> = z.infer<(typeof TEMPLATES)[T]>;

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
}

export const FOOTER_NOTE = "This is an automated message — do not reply.";

export function isTemplateName(name: string): name is TemplateName {
  return Object.prototype.hasOwnProperty.call(TEMPLATES, name);
}

const esc = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Header values must be single-line. */
const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ").trim();

const fmtDate = (isoDate: string) =>
  new Date(isoDate).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" }) + " UTC";

/** A course-local calendar date, "15 October 2026" (grade-by dates are whole Tallinn days). */
const fmtDay = (isoDate: string) => new Date(isoDate).toLocaleDateString("en-GB", { dateStyle: "long", timeZone: "Europe/Tallinn" });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const PREFS_NOTE = "You can switch these emails off under Profile → Notifications.";

interface Body {
  subject: string;
  /** Lead paragraphs, plain text. */
  paragraphs: string[];
  button?: { label: string; href: string };
  /** Shown under the button as plain text (the one-time link must be copyable). */
  afterButton?: string[];
}

function layout(body: Body): RenderedMail {
  const textParts = [...body.paragraphs];
  if (body.button) textParts.push(`${body.button.label}:\n${body.button.href}`);
  if (body.afterButton) textParts.push(...body.afterButton);
  const footerText = `${FOOTER_NOTE}\nDesigned & built by ${MAKER.name} · ${MAKER.email} · ${MAKER.github}`;
  const text = `${textParts.join("\n\n")}\n\n--\n${footerText}\n`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(body.subject)}</title></head>
<body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1b1f24;">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #d8dce1;border-radius:6px;padding:24px;">
<p style="margin:0 0 16px;font-size:13px;font-weight:600;letter-spacing:.04em;color:#4a5560;">ROSGrader</p>
${body.paragraphs.map((p) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.5;">${esc(p)}</p>`).join("\n")}
${
  body.button
    ? `<p style="margin:20px 0;"><a href="${esc(body.button.href)}" style="display:inline-block;background:#1f5fbf;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:5px;font-size:15px;">${esc(body.button.label)}</a></p>
<p style="margin:0 0 14px;font-size:12px;line-height:1.5;color:#4a5560;word-break:break-all;">Or paste this address into your browser:<br>${esc(body.button.href)}</p>`
    : ""
}
${(body.afterButton ?? []).map((p) => `<p style="margin:0 0 14px;font-size:13px;line-height:1.5;color:#4a5560;">${esc(p)}</p>`).join("\n")}
<hr style="border:none;border-top:1px solid #e3e6ea;margin:20px 0 12px;">
<p style="margin:0 0 4px;font-size:12px;color:#4a5560;">${esc(FOOTER_NOTE)}</p>
<p style="margin:0;font-size:12px;color:#6b7580;">Designed &amp; built by ${esc(MAKER.name)} · <a href="mailto:${esc(MAKER.email)}" style="color:#6b7580;">${esc(MAKER.email)}</a> · <a href="${esc(MAKER.github)}" style="color:#6b7580;">GitHub</a></p>
</div></body></html>`;
  return { subject: oneLine(body.subject), text, html };
}

const ACTION_TEXT = { remove: "removal", demote: "demotion to grader" } as const;
const OUTCOME_TEXT = {
  passed: "passed — the change has been applied",
  rejected: "was rejected — nothing changes",
  expired: "expired without enough votes — nothing changes",
  cancelled: "was cancelled — nothing changes",
} as const;

const SECURITY_TEXT = {
  password_created: { subject: "Your ROSGrader password was created", line: "A password was created for your ROSGrader account" },
  password_changed: { subject: "Your ROSGrader password was changed", line: "Your ROSGrader password was changed and your other sessions were signed out" },
  twostep_on: { subject: "Two-step sign-in is on", line: "An authenticator app was set up for your ROSGrader sign-in" },
  twostep_off: { subject: "Two-step sign-in was turned off", line: "Two-step sign-in was turned off for your ROSGrader account" },
  twostep_reset: { subject: "Your two-step sign-in was reset", line: "The authenticator app of your ROSGrader account was removed" },
  twostep_failed: { subject: "A wrong authenticator code was entered for your account", line: "" },
} as const;

const MOODLE_ACCESS_TEXT = {
  expired: { subject: "Your Moodle connection expired — reconnect", paragraphs: ["Moodle no longer accepts your connection, so ROSGrader stopped using it.", "Reconnect it in Admin → Moodle connection; it takes a minute."] },
  stopped: {
    subject: "Moodle sync has stopped for all graders — one admin needs to reconnect",
    paragraphs: ["No admin has a working Moodle connection any more, so submissions are no longer synced for any grader.", "One admin needs to reconnect Moodle in Admin → Moodle connection."],
  },
  reminder: {
    subject: "Reminder: Moodle sync is still stopped",
    paragraphs: ["Submissions are still not synced for any grader, because no admin has a working Moodle connection.", "One admin needs to reconnect Moodle in Admin → Moodle connection."],
  },
  aging: {
    subject: "Your Moodle key expires soon — be ready to connect again",
    paragraphs: ["Your Moodle key expires soon. Connect again when it does, so graders don't notice a gap."],
  },
} as const;

/**
 * Moodle reuses a still-valid key, so a plain reconnect brings back the same expiry. Early renewal needs the Security
 * keys page, which many accounts (TalTech teachers among them) don't have: for them, reconnecting after expiry is the way.
 */
function agingParagraphs(expiresBy: string, estimated: boolean): string[] {
  return [
    `Your Moodle key expires around ${fmtDay(expiresBy)} (${estimated ? "estimated" : "as Moodle shows"}).`,
    "Moodle makes a new key only once this one expires. ROSGrader emails you then: connect again in ROSGrader → Admin → Moodle connection, which takes a minute and gives a fresh 12 weeks.",
    "To renew early instead (only if your Moodle has Preferences → Security keys; many accounts don't): reset or remove the key next to 'Moodle mobile web service' there, then connect again. This also signs your Moodle phone app out.",
  ];
}

const RENDERERS: { [T in TemplateName]: (data: TemplateData<T>) => RenderedMail } = {
  invite: (d) => {
    const where = d.courseName ? `ROSGrader (${d.courseName})` : "ROSGrader";
    return layout({
      subject: `You're invited to ${where} as ${d.role === "admin" ? "an admin" : "a grader"}`,
      paragraphs: [
        `${d.inviterName} invited you to ${where} with the role "${d.role}".`,
        d.email ? `Open the link to create your password. You'll sign in with ${d.email}.` : "Open the link to create your password. You'll sign in with this email address.",
      ],
      button: { label: "Accept the invitation", href: d.link },
      afterButton: [`The link works once and expires on ${fmtDate(d.expiresAt)}. If you didn't expect this invitation, ignore this message.`],
    });
  },
  password_link: (d) =>
    d.purpose === "setup"
      ? layout({
          subject: "Create your ROSGrader password",
          paragraphs: [
            "ROSGrader now uses your email and a password. Create yours:",
            `You'll sign in with ${d.email}.`,
            ...(d.actorName ? [`${d.actorName} sent you this link.`] : []),
          ],
          button: { label: "Create your password", href: d.link },
          afterButton: [`The link works once and expires on ${fmtDate(d.expiresAt)}.`],
        })
      : layout({
          subject: "Choose a new ROSGrader password",
          paragraphs: [
            d.actorName ? `${d.actorName} sent you a link to choose a new password for ${d.email}.` : `Someone asked to reset the password of ${d.email}.`,
            "Choosing a new password signs you out everywhere.",
          ],
          button: { label: "Choose a new password", href: d.link },
          afterButton: [`The link works once and expires on ${fmtDate(d.expiresAt)}. If you didn't ask for it, ignore this message; your password stays the same.`],
        }),
  security_notice: (d) => {
    const { subject, line } = SECURITY_TEXT[d.event];
    return layout({
      subject,
      paragraphs:
        d.event === "twostep_failed"
          ? ["Someone entered your password correctly but the authenticator code was wrong. If this wasn't you, change your password."]
          : [d.actorName ? `${line} (by ${d.actorName}).` : `${line}.`, "If this wasn't you, contact an admin right away."],
      button: { label: "Open Sign-in & security", href: d.link },
    });
  },
  admin_twostep_reset: (d) =>
    layout({
      subject: `Two-step reset for ${d.targetName}`,
      paragraphs: [
        `${d.actorName} reset the two-step sign-in of the admin ${d.targetName}.`,
        "They can now sign in with their password alone until they set up an authenticator again. If you didn't expect this, check Users & invites and the audit log.",
      ],
      button: { label: "Open users & invites", href: d.link },
    }),
  moodle_access: (d) => {
    const text = MOODLE_ACCESS_TEXT[d.kind];
    return layout({
      subject: text.subject,
      paragraphs: d.kind === "aging" && d.expiresBy ? agingParagraphs(d.expiresBy, d.estimated ?? true) : [...text.paragraphs],
      button: { label: "Open Moodle connection", href: d.link },
    });
  },
  governance_opened: (d) =>
    layout({
      subject: `Admin vote needed: ${ACTION_TEXT[d.action]} of ${d.targetName}`,
      paragraphs: [
        `${d.proposerName} proposed the ${ACTION_TEXT[d.action]} of the admin ${d.targetName}.`,
        `As an admin you can vote on the proposal until ${fmtDate(d.expiresAt)}. It passes with yes votes from a majority of the other admins (and at least two).`,
      ],
      button: { label: "Vote on the proposal", href: d.link },
    }),
  governance_decided: (d) =>
    layout({
      subject: `Admin proposal ${d.outcome}: ${ACTION_TEXT[d.action]} of ${d.targetName}`,
      paragraphs: [`The proposal for the ${ACTION_TEXT[d.action]} of ${d.targetName} ${OUTCOME_TEXT[d.outcome]}.`],
      button: { label: "Open users & invites", href: d.link },
    }),
  admin_upn_set: (d) =>
    layout({
      subject: `TalTech username set for ${d.targetName}`,
      paragraphs: [
        `${d.actorName} set the TalTech username of ${d.targetName} to ${d.upn}.`,
        "The next Sign in with Microsoft by that TalTech account opens this ROSGrader account. If you didn't expect this, check Users & invites and the audit log.",
      ],
      button: { label: "Open users & invites", href: d.link },
    }),
  grading_reminder: (d) =>
    layout({
      subject: `${d.remaining} student${d.remaining === 1 ? "" : "s"} left to grade for ${d.taskTitle}`,
      paragraphs: [`You have ${d.remaining} student${d.remaining === 1 ? "" : "s"} left to grade for ${d.taskTitle} (${d.courseName}).`],
      button: { label: "Open my queue", href: d.link },
      afterButton: ["You can switch these reminders off under Profile → Notifications."],
    }),
  reviewer_assigned: (d) =>
    layout({
      subject: `You review the grades of ${d.courseName}`,
      paragraphs: [
        `${d.assignedByName} made you the reviewing admin of ${d.courseName}.`,
        "Graders' submitted grades wait for your approval; only approved grades can be published to Moodle, and only you can publish them.",
      ],
      button: { label: "Open the review list", href: d.link },
    }),
  review_returned: (d) =>
    layout({
      subject: `Returned: your grade for student ${d.studentCode}, ${d.taskTitle}`,
      paragraphs: [`${d.reviewerName} returned your grade for student ${d.studentCode} (${d.taskTitle}) with this note:`, d.note, "Please adjust it and submit it again."],
      button: { label: "Open my queue", href: d.link },
    }),
  review_edited: (d) =>
    layout({
      subject: `Your grade for student ${d.studentCode}, ${d.taskTitle} was edited by ${d.reviewerName}`,
      paragraphs: [
        `Your grade for student ${d.studentCode} (${d.taskTitle}) was edited by ${d.reviewerName} and approved.`,
        d.changes.length > 0 ? `What changed:\n${d.changes.map((c) => `• ${c}`).join("\n")}` : "The answers stayed the same; the comments or adjustments changed.",
      ],
      button: { label: "Open my queue", href: d.link },
    }),
  review_digest: (d) =>
    layout({
      subject: `${d.count} grade${d.count === 1 ? "" : "s"} waiting for your review`,
      paragraphs: [`${d.count} submitted grade${d.count === 1 ? "" : "s"} of ${d.courseName} wait${d.count === 1 ? "s" : ""} for your review.`],
      button: { label: "Open the review list", href: d.link },
    }),
  students_assigned: (d) =>
    layout({
      subject: `${plural(d.count, "new student")} to grade in ${d.taskTitle}`,
      paragraphs: [
        `You have ${plural(d.count, "new student")} to grade in ${d.taskTitle} (${d.courseName}).`,
        ...(d.automatic ? ["They were assigned automatically as their work arrived. More may follow today: they appear in your queue without another email."] : []),
        ...(d.gradeBy ? [`Grade by ${fmtDay(d.gradeBy)}.`] : []),
      ],
      button: { label: "Open my queue", href: d.link },
      afterButton: [PREFS_NOTE],
    }),
  submission_resubmitted: (d) =>
    layout({
      subject: d.reopened ? `Reopened: student ${d.studentCode}, ${d.taskTitle}` : `Resubmitted: student ${d.studentCode}, ${d.taskTitle}`,
      paragraphs: [
        d.reopened
          ? `The submission of student ${d.studentCode} for ${d.taskTitle} was reopened in Moodle; a new version may follow.`
          : `Student ${d.studentCode} submitted a new version of ${d.taskTitle}. Please check it again.`,
      ],
      button: { label: "Open my queue", href: d.link },
      afterButton: [PREFS_NOTE],
    }),
  review_waiting: (d) =>
    layout({
      subject:
        d.reason === "complete"
          ? `${d.taskTitle} is fully graded: ${plural(d.waiting, "grade")} waiting for your review`
          : `${d.taskTitle} is due today: ${plural(d.waiting, "grade")} waiting for your review`,
      paragraphs:
        d.reason === "complete"
          ? [`Every submission of ${d.taskTitle} (${d.courseName}) is graded: ${plural(d.waiting, "grade")} waiting for your review.`]
          : [
              `${d.taskTitle} (${d.courseName}) is due today: ${plural(d.waiting, "grade")} waiting for your review, ${plural(d.notGraded, "student")} not graded yet.`,
              ...(d.byGrader.length > 0 ? [`Not graded yet, by grader:\n${d.byGrader.map((l) => `• ${l}`).join("\n")}`] : []),
            ],
      button: { label: "Open the review list", href: d.link },
      afterButton: [PREFS_NOTE],
    }),
  grade_due: (d) =>
    layout({
      subject:
        d.stage === "today"
          ? `Due today: ${plural(d.remaining, "student")} left in ${d.taskTitle}`
          : `${plural(d.remaining, "student")} left in ${d.taskTitle}, due ${fmtDay(d.gradeBy)}`,
      paragraphs: [`You have ${plural(d.remaining, "student")} left to grade in ${d.taskTitle} (${d.courseName}). Grade by ${fmtDay(d.gradeBy)}.`],
      button: { label: "Open my queue", href: d.link },
      afterButton: [PREFS_NOTE],
    }),
  distribution_status: (d) => {
    const extra = [
      ...(d.waiting > 0 ? [`${plural(d.waiting, "student")} still on an extension; they are handled when it ends.`] : []),
      ...(d.needsAdmin > 0 ? [`${plural(d.needsAdmin, "student")} need${d.needsAdmin === 1 ? "s" : ""} a grader chosen by an admin (dropped, or held by a deactivated user).`] : []),
    ];
    return d.mode === "automatic"
      ? layout({
          subject: `${d.taskTitle}: deadline passed, ${plural(d.allocated, "student")} handed out`,
          paragraphs: [
            `The deadline of ${d.taskTitle} (${d.courseName}) passed an hour ago. Automatic distribution has handed out ${plural(d.allocated, "student")} to the graders; late work is assigned as it arrives.`,
            ...extra,
          ],
          button: { label: "Open the allocation", href: d.link },
          afterButton: [PREFS_NOTE],
        })
      : layout({
          subject: `${d.taskTitle}: ${plural(d.ready, "submission")} to distribute`,
          paragraphs: [
            `The deadline of ${d.taskTitle} (${d.courseName}) has passed and ${plural(d.ready, "submission")} ${d.ready === 1 ? "waits" : "wait"} to be distributed. Automatic distribution is off for this course, so an admin distributes them on the allocation page.`,
            ...extra,
            "This reminder repeats daily for a week while submissions wait.",
          ],
          button: { label: "Open the allocation", href: d.link },
          afterButton: [PREFS_NOTE],
        });
  },
};

/** Validate a payload against its template. Throws a ZodError when it doesn't fit. */
export function parsePayload<T extends TemplateName>(template: T, payload: unknown): TemplateData<T> {
  return TEMPLATES[template].parse(payload) as TemplateData<T>;
}

export function renderTemplate<T extends TemplateName>(template: T, payload: unknown): RenderedMail {
  const data = parsePayload(template, payload);
  return (RENDERERS[template] as (d: TemplateData<T>) => RenderedMail)(data);
}
