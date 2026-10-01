import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog, invites, mailOutbox } from "@/lib/db/schema";
import { processOutbox, renderQueued } from "@/lib/mail/outbox";
import type { MailTransport, OutgoingMail } from "@/lib/mail/transport";
import { identity, insertUser, memoryDb, testEnv } from "@/test/helpers";
import { admitIdentity } from "./gate";
import { createEmailedInvite, listInvites, resendInvite } from "./invites";
import { AccessDeniedError, type Actor } from "./types";

const t0 = new Date("2026-10-01T08:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const tokenOf = (link: string) => link.split("/invite/")[1];

describe("emailed invites", () => {
  let db: Db;
  let admin: Actor;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    const u = insertUser(db, "admin", { fullName: "Admin One" });
    admin = { id: u.id, role: u.role };
  });

  it("binds the invite to the email and queues a mail with link, course, inviter, role and expiry", () => {
    const { invite, link } = createEmailedInvite(db, admin, { role: "grader", email: " New.Grader@Example.TEST ", courseName: "IAS0220 · 2026 Autumn" }, t0);
    expect(invite.boundEmail).toBe("new.grader@example.test");
    const mail = db.select().from(mailOutbox).get()!;
    expect(mail).toMatchObject({ toAddress: "new.grader@example.test", template: "invite", status: "queued", createdBy: admin.id });
    const rendered = renderQueued(mail);
    expect(rendered.text).toContain(link);
    expect(rendered.html).toContain(link);
    expect(rendered.text).toContain("Admin One");
    expect(rendered.text).toContain("IAS0220 · 2026 Autumn");
    expect(rendered.text).toContain('"grader"');
    expect(rendered.text).toContain("8 October 2026");
    expect(invite.expiresAt.getTime()).toBe(t0.getTime() + 7 * DAY);
  });

  it("requires an email and refuses an invalid one without creating anything", () => {
    expect(() => createEmailedInvite(db, admin, { role: "grader", email: "" })).toThrow(/email/i);
    expect(() => createEmailedInvite(db, admin, { role: "grader", email: "not-an-email" })).toThrow(/email/i);
    expect(db.select().from(invites).all()).toHaveLength(0);
    expect(db.select().from(mailOutbox).all()).toHaveLength(0);
  });

  it("refuses an address that already has an account", () => {
    const existing = insertUser(db, "grader", { email: "taken@example.test" });
    expect(existing).toBeDefined();
    expect(() => createEmailedInvite(db, admin, { role: "grader", email: "Taken@Example.test" })).toThrow(/already has an account/);
    expect(db.select().from(invites).all()).toHaveLength(0);
  });

  it("is admin-only", () => {
    const grader = insertUser(db, "grader");
    expect(() => createEmailedInvite(db, { id: grader.id, role: "grader" }, { role: "grader", email: "x@example.test" })).toThrow(AccessDeniedError);
  });

  it("only the invited email can redeem the link (bound email enforced at the gate)", () => {
    const { link } = createEmailedInvite(db, admin, { role: "grader", email: "invitee@example.test" }, t0);
    const wrong = admitIdentity(db, identity({ email: "someone.else@example.test" }), tokenOf(link), t0);
    expect(wrong).toMatchObject({ ok: false, reason: "email_mismatch" });
    const right = admitIdentity(db, identity({ email: "Invitee@Example.test" }), tokenOf(link), t0);
    expect(right).toMatchObject({ ok: true, via: "invite" });
  });

  it("stores the one-time token nowhere in plain text: not in the invite row, the outbox row or the audit log", () => {
    const { link } = createEmailedInvite(db, admin, { role: "grader", email: "invitee@example.test" }, t0);
    const token = tokenOf(link);
    const dump = JSON.stringify([db.select().from(invites).all(), db.select().from(mailOutbox).all(), db.select().from(auditLog).all()]);
    expect(dump).not.toContain(token);
  });

  it("delivers the link in the sent mail and wipes the stored payload", async () => {
    const { link } = createEmailedInvite(db, admin, { role: "grader", email: "invitee@example.test" }, t0);
    const sent: OutgoingMail[] = [];
    const transport: MailTransport = { kind: "smtp", async send(m) { sent.push(m); } };
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
    await processOutbox(db, t0, transport);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain(link);
    expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toContain(tokenOf(link));
    expect(db.select().from(mailOutbox).get()?.payload).toBe("");
  });

  describe("resend", () => {
    it("revokes the previous token, issues a new one and queues a second mail", () => {
      const first = createEmailedInvite(db, admin, { role: "admin", email: "invitee@example.test" }, t0);
      const later = new Date(t0.getTime() + DAY);
      const second = resendInvite(db, admin, first.invite.id, "IAS0220", later);

      expect(tokenOf(second.link)).not.toBe(tokenOf(first.link));
      expect(second.invite).toMatchObject({ role: "admin", boundEmail: "invitee@example.test" });
      expect(second.invite.expiresAt.getTime()).toBe(later.getTime() + 7 * DAY);
      expect(db.select().from(invites).where(eq(invites.id, first.invite.id)).get()?.revokedAt).toEqual(later);

      // the old link no longer admits, the new one does
      expect(admitIdentity(db, identity({ email: "invitee@example.test" }), tokenOf(first.link), later)).toMatchObject({ ok: false, reason: "invite_revoked" });
      expect(admitIdentity(db, identity({ email: "invitee@example.test" }), tokenOf(second.link), later)).toMatchObject({ ok: true, via: "invite" });

      const mails = db.select().from(mailOutbox).orderBy(mailOutbox.id).all();
      expect(mails).toHaveLength(2);
      expect(renderQueued(mails[1]).text).toContain(second.link);
      expect(renderQueued(mails[1]).text).not.toContain(first.link);
      expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("invite.resend");
    });

    it("can resend an expired invite", () => {
      const first = createEmailedInvite(db, admin, { role: "grader", email: "invitee@example.test", expiresInDays: 1 }, t0);
      const later = new Date(t0.getTime() + 3 * DAY);
      const second = resendInvite(db, admin, first.invite.id, null, later);
      const byId = new Map(listInvites(db, admin, later).map((i) => [i.id, i.status]));
      expect(byId.get(second.invite.id)).toBe("pending");
      expect(byId.get(first.invite.id)).toBe("expired");
    });

    it("refuses used, revoked, unbound and unknown invites", () => {
      const used = createEmailedInvite(db, admin, { role: "grader", email: "a@example.test" }, t0);
      admitIdentity(db, identity({ email: "a@example.test" }), tokenOf(used.link), t0);
      expect(() => resendInvite(db, admin, used.invite.id, null, t0)).toThrow(/already used/);

      const first = createEmailedInvite(db, admin, { role: "grader", email: "b@example.test" }, t0);
      resendInvite(db, admin, first.invite.id, null, t0);
      expect(() => resendInvite(db, admin, first.invite.id, null, t0)).toThrow(/revoked/);

      const unbound = db.insert(invites).values({ tokenHash: "h", role: "grader", createdBy: admin.id, createdAt: t0, expiresAt: new Date(t0.getTime() + DAY) }).returning().get();
      expect(() => resendInvite(db, admin, unbound.id, null, t0)).toThrow(/email/);
      expect(() => resendInvite(db, admin, 9999, null, t0)).toThrow(/not found/);
    });

    it("is admin-only", () => {
      const first = createEmailedInvite(db, admin, { role: "grader", email: "b@example.test" }, t0);
      const grader = insertUser(db, "grader");
      expect(() => resendInvite(db, { id: grader.id, role: "grader" }, first.invite.id)).toThrow(AccessDeniedError);
    });
  });
});
