import nodemailer from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import type Mail from "nodemailer/lib/mailer";
import type { RenderedMail } from "./templates";

/** Environment-like map (process.env or a test fixture). */
export type Env = Record<string, string | undefined>;

export interface OutgoingMail extends RenderedMail {
  to: string;
}

export interface MailTransport {
  /** "smtp" delivers; "dev" only captures (local runs and tests). */
  readonly kind: "smtp" | "dev";
  send(mail: OutgoingMail): Promise<void>;
}

export const SMTP_HOST = "smtp.gmail.com";
export const SMTP_PORT = 465;

export function smtpConfigured(env: Env = process.env): boolean {
  return Boolean(env.SMTP_USER?.trim() && env.SMTP_APP_PASSWORD?.trim());
}

export function fromName(env: Env = process.env): string {
  return env.MAIL_FROM_NAME?.trim() || "ROSGrader";
}

/** Gmail app passwords are shown in groups of four with spaces; accept them pasted that way. */
export function smtpOptions(env: Env = process.env): SMTPTransport.Options {
  return {
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: true,
    auth: { user: env.SMTP_USER!.trim(), pass: env.SMTP_APP_PASSWORD!.replace(/\s+/g, "") },
  };
}

/** The message as handed to nodemailer: dedicated no-reply sender, no Reply-To, marked as automatic. */
export function buildMessage(mail: OutgoingMail, env: Env = process.env): Mail.Options {
  return {
    from: { name: fromName(env), address: env.SMTP_USER?.trim() || "noreply@invalid.example" },
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    headers: { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All" },
  };
}

/** Wrap a nodemailer transporter (SMTP in production, `jsonTransport` in tests). */
export function nodemailerTransport(transporter: Pick<Mail, "sendMail">, env: Env = process.env): MailTransport {
  return {
    kind: "smtp",
    async send(mail) {
      await transporter.sendMail(buildMessage(mail, env));
    },
  };
}

export function smtpTransport(env: Env = process.env): MailTransport {
  return nodemailerTransport(nodemailer.createTransport(smtpOptions(env)), env);
}

/** Does not deliver: the outbox keeps the rendered message instead. */
export const devTransport: MailTransport = { kind: "dev", async send() {} };

export type TransportChoice = { transport: MailTransport } | { transport: null; reason: string };

let override: MailTransport | null = null;
/** Tests inject a fake transport here. */
export function setTransportOverride(transport: MailTransport | null): void {
  override = transport;
}

/**
 * SMTP when configured; otherwise the capturing dev transport outside production (or with MAIL_TRANSPORT=dev);
 * in production without SMTP nothing is sent and entries stay queued so the admin sees why.
 */
export function chooseTransport(env: Env = process.env): TransportChoice {
  if (override) return { transport: override };
  if (env.MAIL_TRANSPORT === "dev") return { transport: devTransport };
  if (smtpConfigured(env)) return { transport: smtpTransport(env) };
  if (env.NODE_ENV !== "production") return { transport: devTransport };
  return { transport: null, reason: "Mail is not configured: set SMTP_USER and SMTP_APP_PASSWORD (see docs/runbooks/gmail-noreply.md)." };
}
