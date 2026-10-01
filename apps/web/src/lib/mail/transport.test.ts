import nodemailer from "nodemailer";
import { afterEach, describe, expect, it } from "vitest";
import { buildMessage, chooseTransport, devTransport, nodemailerTransport, setTransportOverride, smtpConfigured, smtpOptions } from "./transport";

const env = (extra: Record<string, string> = {}) => ({ NODE_ENV: "production", ...extra });
const mail = { to: "someone@example.test", subject: "Hello", text: "plain", html: "<p>html</p>" };

afterEach(() => setTransportOverride(null));

describe("smtp transport", () => {
  it("targets Gmail over implicit TLS with the app password (spaces removed)", () => {
    expect(smtpOptions(env({ SMTP_USER: "rosgrader.noreply@example.test", SMTP_APP_PASSWORD: "abcd efgh ijkl mnop" }))).toEqual({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user: "rosgrader.noreply@example.test", pass: "abcdefghijklmnop" },
    });
  });

  it("builds a no-reply message: named sender, no Reply-To, text and html, automatic headers", async () => {
    const e = env({ SMTP_USER: "rosgrader.noreply@example.test", SMTP_APP_PASSWORD: "x".repeat(16), MAIL_FROM_NAME: "ROSGrader" });
    const transporter = nodemailer.createTransport({ jsonTransport: true });
    const sent: unknown[] = [];
    const real = transporter.sendMail.bind(transporter);
    const spy = { sendMail: async (m: Parameters<typeof real>[0]) => (sent.push(m), real(m)) };
    await nodemailerTransport(spy as never, e).send(mail);
    const m = sent[0] as ReturnType<typeof buildMessage>;
    expect(m.from).toEqual({ name: "ROSGrader", address: "rosgrader.noreply@example.test" });
    expect(m.to).toBe("someone@example.test");
    expect(m.text).toBe("plain");
    expect(m.html).toBe("<p>html</p>");
    expect(m).not.toHaveProperty("replyTo");
    expect(m.headers).toMatchObject({ "Auto-Submitted": "auto-generated" });
  });

  it("serialises through a real nodemailer transport without a Reply-To header", async () => {
    const transporter = nodemailer.createTransport({ jsonTransport: true });
    const info = (await transporter.sendMail(buildMessage(mail, env({ SMTP_USER: "n@example.test" })))) as unknown as { message: string };
    const json = JSON.parse(info.message) as Record<string, unknown>;
    expect(json.replyTo).toBeUndefined();
    expect(json.subject).toBe("Hello");
  });
});

describe("transport choice", () => {
  it("uses SMTP when both credentials are set", () => {
    const e = env({ SMTP_USER: "n@example.test", SMTP_APP_PASSWORD: "pw" });
    expect(smtpConfigured(e)).toBe(true);
    expect(chooseTransport(e).transport?.kind).toBe("smtp");
  });

  it("captures only (no delivery) outside production without SMTP", () => {
    expect(chooseTransport({ NODE_ENV: "development" }).transport).toBe(devTransport);
    expect(chooseTransport({ NODE_ENV: "test", SMTP_USER: "n@example.test" }).transport).toBe(devTransport);
  });

  it("sends nothing in production when SMTP is missing, and says why", () => {
    const c = chooseTransport(env());
    expect(c.transport).toBeNull();
    expect("reason" in c && c.reason).toContain("gmail-noreply.md");
  });

  it("MAIL_TRANSPORT=dev forces the capturing transport", () => {
    expect(chooseTransport(env({ MAIL_TRANSPORT: "dev", SMTP_USER: "n@example.test", SMTP_APP_PASSWORD: "pw" })).transport).toBe(devTransport);
  });
});
