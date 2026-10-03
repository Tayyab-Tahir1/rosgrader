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

const RENDERERS: { [T in TemplateName]: (data: TemplateData<T>) => RenderedMail } = {
  invite: (d) => {
    const where = d.courseName ? `ROSGrader (${d.courseName})` : "ROSGrader";
    return layout({
      subject: `You're invited to ${where} as ${d.role === "admin" ? "an admin" : "a grader"}`,
      paragraphs: [
        `${d.inviterName} invited you to ${where} with the role "${d.role}".`,
        "Open the link below and sign in with your TalTech Uni-ID. The invitation only works for this email address.",
      ],
      button: { label: "Accept the invitation", href: d.link },
      afterButton: [`The link works once and expires on ${fmtDate(d.expiresAt)}. If you didn't expect this invitation, ignore this message.`],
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
};

/** Validate a payload against its template. Throws a ZodError when it doesn't fit. */
export function parsePayload<T extends TemplateName>(template: T, payload: unknown): TemplateData<T> {
  return TEMPLATES[template].parse(payload) as TemplateData<T>;
}

export function renderTemplate<T extends TemplateName>(template: T, payload: unknown): RenderedMail {
  const data = parsePayload(template, payload);
  return (RENDERERS[template] as (d: TemplateData<T>) => RenderedMail)(data);
}
