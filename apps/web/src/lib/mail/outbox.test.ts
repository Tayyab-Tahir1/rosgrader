import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccessDeniedError, type Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { appSettings, auditLog, mailOutbox } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { goLive } from "@/lib/safety/mode";
import { backoffMs, capturedMessage, enqueueMail, listOutbox, MAX_ATTEMPTS, outboxSummary, processOutbox, renderQueued, retryMail, sanitizeError } from "./outbox";
import type { MailTransport, OutgoingMail } from "./transport";

const t0 = new Date("2026-10-01T08:00:00Z");
const MIN = 60_000;
const reminder = { taskTitle: "Task 2", courseName: "IAS0220", remaining: 3, link: "https://rosgrader.example.test/queue" };

function fakeTransport(fail: (n: number) => Error | null = () => null): MailTransport & { sent: OutgoingMail[]; calls: number } {
  const t = {
    kind: "smtp" as const,
    sent: [] as OutgoingMail[],
    calls: 0,
    async send(mail: OutgoingMail) {
      t.calls += 1;
      const err = fail(t.calls);
      if (err) throw err;
      t.sent.push(mail);
    },
  };
  return t;
}

describe("outbox", () => {
  let db: Db;
  let admin: Actor;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    const u = insertUser(db, "admin");
    admin = { id: u.id, role: u.role };
  });

  it("queues with the payload encrypted at rest", () => {
    const id = enqueueMail(db, "grader@example.test", "grading_reminder", reminder, {}, t0)!;
    const row = db.select().from(mailOutbox).where(eq(mailOutbox.id, id)).get()!;
    expect(row.status).toBe("queued");
    expect(row.payload).not.toContain("Task 2");
    expect(renderQueued(row).subject).toContain("Task 2");
  });

  it("refuses a malformed address or payload", () => {
    expect(() => enqueueMail(db, "not an email", "grading_reminder", reminder)).toThrow();
    expect(() => enqueueMail(db, "a@example.test", "grading_reminder", { ...reminder, remaining: 0 })).toThrow();
    expect(() => enqueueMail(db, "a@example.test\r\nbcc:x@example.test", "grading_reminder", reminder)).toThrow();
  });

  it("ignores a repeated dedupe key", () => {
    expect(enqueueMail(db, "a@example.test", "grading_reminder", reminder, { dedupeKey: "k1" })).not.toBeNull();
    expect(enqueueMail(db, "a@example.test", "grading_reminder", reminder, { dedupeKey: "k1" })).toBeNull();
    expect(db.select().from(mailOutbox).all()).toHaveLength(1);
  });

  it("delivers, marks sent and wipes the stored payload", async () => {
    const id = enqueueMail(db, "grader@example.test", "grading_reminder", reminder, {}, t0)!;
    const transport = fakeTransport();
    const r = await processOutbox(db, t0, transport);
    expect(r.sent).toBe(1);
    expect(transport.sent[0].to).toBe("grader@example.test");
    expect(transport.sent[0].subject).toContain("Task 2");
    const row = db.select().from(mailOutbox).where(eq(mailOutbox.id, id)).get()!;
    expect(row).toMatchObject({ status: "sent", attempts: 1, payload: "", transport: "smtp" });
    expect(row.sentAt).toEqual(t0);
    expect(row.devMessage).toBeNull();
  });

  it("retries with exponential backoff and fails for good after 5 attempts", async () => {
    const id = enqueueMail(db, "grader@example.test", "grading_reminder", reminder, {}, t0)!;
    const transport = fakeTransport(() => new Error("connect ECONNREFUSED"));
    let now = t0;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const r = await processOutbox(db, now, transport);
      const row = db.select().from(mailOutbox).where(eq(mailOutbox.id, id)).get()!;
      expect(row.attempts).toBe(attempt);
      expect(row.lastError).toBe("connect ECONNREFUSED");
      if (attempt < MAX_ATTEMPTS) {
        expect(r.retrying).toBe(1);
        expect(row.status).toBe("queued");
        expect(row.nextAttemptAt).toEqual(new Date(now.getTime() + backoffMs(attempt)));
        // not due one second early
        const early = await processOutbox(db, new Date(row.nextAttemptAt!.getTime() - 1000), transport);
        expect(early).toMatchObject({ sent: 0, retrying: 0 });
        now = row.nextAttemptAt!;
      } else {
        expect(r.failed).toBe(1);
        expect(row.status).toBe("failed");
        expect(row.nextAttemptAt).toBeNull();
      }
    }
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([MIN, 2 * MIN, 4 * MIN, 8 * MIN]);
    expect(transport.calls).toBe(MAX_ATTEMPTS);
    // a failed mail is not picked up again
    await processOutbox(db, new Date(now.getTime() + 60 * MIN), transport);
    expect(transport.calls).toBe(MAX_ATTEMPTS);
  });

  it("recovers after a transient failure", async () => {
    const id = enqueueMail(db, "grader@example.test", "grading_reminder", reminder, {}, t0)!;
    const transport = fakeTransport((n) => (n === 1 ? new Error("temporary") : null));
    await processOutbox(db, t0, transport);
    await processOutbox(db, new Date(t0.getTime() + MIN), transport);
    const row = db.select().from(mailOutbox).where(eq(mailOutbox.id, id)).get()!;
    expect(row).toMatchObject({ status: "sent", attempts: 2, lastError: null });
  });

  it("stops at the daily cap and resumes when sent mails age out", async () => {
    for (let i = 0; i < 4; i++) enqueueMail(db, `g${i}@example.test`, "grading_reminder", reminder, {}, t0);
    const env = { MAIL_DAILY_CAP: "3", ROSGRADER_SAFE_MODE: "0" };
    const transport = fakeTransport();
    const first = await processOutbox(db, t0, transport, env);
    expect(first).toMatchObject({ sent: 3 });
    const capped = await processOutbox(db, new Date(t0.getTime() + 60 * MIN), transport, env);
    expect(capped).toMatchObject({ sent: 0, skippedByCap: 1 });
    expect(outboxSummary(db, admin, new Date(t0.getTime() + 60 * MIN), env)).toMatchObject({ queued: 1, sent: 3, sentLast24h: 3, cap: 3 });
    const later = await processOutbox(db, new Date(t0.getTime() + 25 * 60 * MIN), transport, env);
    expect(later.sent).toBe(1);
  });

  it("dev transport captures the rendered message instead of delivering", async () => {
    const id = enqueueMail(db, "grader@example.test", "grading_reminder", reminder, {}, t0)!;
    await processOutbox(db, t0, undefined, { NODE_ENV: "test", ROSGRADER_SAFE_MODE: "0" });
    const row = db.select().from(mailOutbox).where(eq(mailOutbox.id, id)).get()!;
    expect(row.transport).toBe("dev");
    expect(JSON.parse(row.devMessage!).subject).toContain("Task 2");
  });

  it("leaves mail queued when production has no SMTP configured", async () => {
    enqueueMail(db, "grader@example.test", "grading_reminder", reminder, {}, t0);
    const r = await processOutbox(db, t0, undefined, { NODE_ENV: "production", ROSGRADER_SAFE_MODE: "0" });
    expect(r.notConfigured).toBe(true);
    expect(db.select().from(mailOutbox).get()?.status).toBe("queued");
  });

  it("never prints the message or the payload to the console", async () => {
    const spies = [vi.spyOn(console, "log"), vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
    enqueueMail(db, "grader@example.test", "invite", { link: "https://rosgrader.example.test/invite/SECRETTOKEN", courseName: null, inviterName: "A", role: "grader", expiresAt: t0.toISOString() }, {}, t0);
    await processOutbox(db, t0, fakeTransport(() => new Error("boom https://rosgrader.example.test/invite/SECRETTOKEN")));
    await processOutbox(db, t0, fakeTransport());
    expect(JSON.stringify(spies.map((s) => s.mock.calls))).not.toContain("SECRETTOKEN");
  });

  it("redacts the SMTP password from stored errors", () => {
    const env = { SMTP_APP_PASSWORD: "abcd efgh ijkl mnop" };
    expect(sanitizeError(new Error("535 bad login abcdefghijklmnop for user"), env)).toBe("535 bad login [redacted] for user");
    expect(sanitizeError(new Error("x\n".repeat(400)), env).length).toBeLessThanOrEqual(300);
  });

  it("lists for admins only, newest first, without any payload", () => {
    const a = enqueueMail(db, "a@example.test", "grading_reminder", reminder, {}, t0)!;
    const b = enqueueMail(db, "b@example.test", "grading_reminder", reminder, {}, t0)!;
    const rows = listOutbox(db, admin);
    expect(rows.map((r) => r.id)).toEqual([b, a]);
    expect(JSON.stringify(rows)).not.toContain("payload");
    const grader = insertUser(db, "grader");
    expect(() => listOutbox(db, { id: grader.id, role: "grader" })).toThrow(AccessDeniedError);
  });

  it("lets an admin retry a failed mail (audited) but not a sent one", async () => {
    const id = enqueueMail(db, "a@example.test", "grading_reminder", reminder, {}, t0)!;
    db.update(mailOutbox).set({ status: "failed", attempts: MAX_ATTEMPTS, lastError: "x" }).where(eq(mailOutbox.id, id)).run();
    retryMail(db, admin, id, t0);
    expect(db.select().from(mailOutbox).get()).toMatchObject({ status: "queued", attempts: 0 });
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("mail.retry");
    await processOutbox(db, t0, fakeTransport());
    expect(() => retryMail(db, admin, id, t0)).toThrow(/already sent/);
    const grader = insertUser(db, "grader");
    expect(() => retryMail(db, { id: grader.id, role: "grader" }, id)).toThrow(AccessDeniedError);
  });
});

describe("outbox in safe mode", () => {
  let db: Db;
  let admin: Actor;
  const env = { ROSGRADER_SAFE_MODE: "0", ROSGRADER_SAFE_MAIL_TO: "Tester@Example.test, other.tester@example.test" };
  beforeEach(() => {
    testEnv();
    db = memoryDb({ safe: true });
    const u = insertUser(db, "admin");
    admin = { id: u.id, role: u.role };
  });

  // composed while the allowlist still covered everyone: the send-time check is the second line of defence
  const wide = { ROSGRADER_SAFE_MODE: "0", ROSGRADER_SAFE_MAIL_TO: "tester@example.test,student@example.test,s0@example.test,s1@example.test,s2@example.test" };
  it("delivers only to allowlisted addresses; everything else is suppressed and never sent later", async () => {
    const ok = enqueueMail(db, "tester@example.test", "grading_reminder", reminder, { env: wide }, t0)!;
    const student = enqueueMail(db, "student@example.test", "grading_reminder", reminder, { env: wide }, t0)!;
    const transport = fakeTransport();
    const r = await processOutbox(db, t0, transport, env);
    expect(r).toMatchObject({ sent: 1, suppressed: 1 });
    expect(transport.sent.map((m) => m.to)).toEqual(["tester@example.test"]);
    expect(db.select().from(mailOutbox).where(eq(mailOutbox.id, ok)).get()?.status).toBe("sent");
    const row = db.select().from(mailOutbox).where(eq(mailOutbox.id, student)).get()!;
    expect(row).toMatchObject({ status: "suppressed", payload: "", nextAttemptAt: null });
    expect(row.lastError).toMatch(/safe mode/);
    expect(JSON.parse(row.devMessage!).subject).toContain("Task 2");
    // later passes — even in live mode — leave it alone
    const live = { ROSGRADER_SAFE_MODE: "0" };
    db.update(appSettings).set({ value: "live" }).where(eq(appSettings.key, "safety.mode")).run();
    db.insert(appSettings).values({ key: "safety.mode", value: "live", updatedAt: t0 }).onConflictDoNothing().run();
    await processOutbox(db, new Date(t0.getTime() + 60 * MIN), transport, live);
    expect(transport.sent).toHaveLength(1);
    expect(db.select().from(mailOutbox).where(eq(mailOutbox.id, student)).get()?.status).toBe("suppressed");
    expect(() => retryMail(db, admin, student, t0)).toThrow(/suppressed/);
  });

  it("an env that forces safe mode suppresses even when the setting says live", async () => {
    db.insert(appSettings).values({ key: "safety.mode", value: "live", updatedAt: t0 }).run();
    enqueueMail(db, "student@example.test", "grading_reminder", reminder, {}, t0);
    const r = await processOutbox(db, t0, fakeTransport(), { ROSGRADER_SAFE_MAIL_TO: "tester@example.test" });
    expect(r.suppressed).toBe(1);
  });

  it("keeps the rendered message for the tester but never an invite token", async () => {
    const link = "https://rosgrader.example.test/invite/SECRETTOKEN_abc-123";
    const id = enqueueMail(db, "student@example.test", "invite", { link, courseName: "IAS0220", inviterName: "Admin", role: "grader", expiresAt: t0.toISOString() }, {}, t0)!;
    await processOutbox(db, t0, fakeTransport(), env);
    const row = db.select().from(mailOutbox).where(eq(mailOutbox.id, id)).get()!;
    expect(row.devMessage).not.toContain("SECRETTOKEN");
    const shown = capturedMessage(db, admin, id)!;
    expect(shown.text).toContain("IAS0220");
    expect(shown.text).toContain("/invite/[token hidden]");
    expect(shown.html).toContain("/invite/[token hidden]");
    expect(JSON.stringify(db.select().from(mailOutbox).all())).not.toContain("SECRETTOKEN");
  });

  it("suppressed mail does not use up the daily cap and counts in the summary", async () => {
    for (let i = 0; i < 3; i++) enqueueMail(db, `s${i}@example.test`, "grading_reminder", reminder, { env: wide }, t0);
    enqueueMail(db, "tester@example.test", "grading_reminder", reminder, { env: wide }, t0);
    const e = { ...env, MAIL_DAILY_CAP: "1" };
    const r = await processOutbox(db, t0, fakeTransport(), e);
    expect(r).toMatchObject({ suppressed: 3, sent: 1 });
    expect(outboxSummary(db, admin, t0, e)).toMatchObject({ suppressed: 3, sent: 1, queued: 0 });
  });
});

describe("fix round 1 — item 2: suppression is decided at enqueue and re-checked per row", () => {
  const env = { ROSGRADER_SAFE_MODE: "0", ROSGRADER_SAFE_MAIL_TO: "tester@example.test" };
  const link = "https://rosgrader.example.test/invite/SECRETTOKEN_abc-123";
  const invite = { link, courseName: "IAS0220", inviterName: "Admin", role: "grader" as const, expiresAt: t0.toISOString() };
  let db: Db;
  let admin: Actor;
  const setMode = (mode: "safe" | "live") =>
    db.insert(appSettings).values({ key: "safety.mode", value: mode, updatedAt: t0 }).onConflictDoUpdate({ target: appSettings.key, set: { value: mode } }).run();
  beforeEach(() => {
    testEnv();
    db = memoryDb({ safe: true });
    admin = { id: insertUser(db, "admin").id, role: "admin" };
  });

  it("path 1 (SMTP not configured yet): a mail to a real address composed in safe mode is stored suppressed straight away, so going live can't send it", async () => {
    const id = enqueueMail(db, "student@example.test", "invite", invite, { env }, t0)!;
    const row = db.select().from(mailOutbox).where(eq(mailOutbox.id, id)).get()!;
    expect(row).toMatchObject({ status: "suppressed", payload: "", transport: "suppressed" });
    expect(row.devMessage).not.toContain("SECRETTOKEN");
    expect(JSON.parse(row.devMessage!).text).toContain("/invite/[token hidden]");
    // an allowlisted tester stays queued
    const ok = enqueueMail(db, "tester@example.test", "invite", invite, { env }, t0)!;
    expect(db.select().from(mailOutbox).where(eq(mailOutbox.id, ok)).get()?.status).toBe("queued");
    // later, live: nothing is sent for the suppressed row, even in production with SMTP configured
    setMode("live");
    const transport = fakeTransport();
    await processOutbox(db, t0, transport, { ROSGRADER_SAFE_MODE: "0" });
    expect(transport.sent.map((m) => m.to)).toEqual(["tester@example.test"]);
  });

  it("path 2 (more than one batch): a backlog of 25 safe-mode mails never becomes sendable", async () => {
    for (let i = 0; i < 25; i++) enqueueMail(db, `s${i}@example.test`, "grading_reminder", reminder, { env }, t0);
    expect(db.select().from(mailOutbox).all().every((m) => m.status === "suppressed")).toBe(true);
    setMode("live");
    const transport = fakeTransport();
    for (let pass = 0; pass < 3; pass++) await processOutbox(db, new Date(t0.getTime() + pass * 60_000), transport, { ROSGRADER_SAFE_MODE: "0" });
    expect(transport.calls).toBe(0);
  });

  it("path 3 (a switch mid-pass): the mode is re-read before each send, not once per pass", async () => {
    setMode("live");
    for (let i = 0; i < 3; i++) enqueueMail(db, `s${i}@example.test`, "grading_reminder", reminder, { env: { ROSGRADER_SAFE_MODE: "0" } }, t0);
    expect(db.select().from(mailOutbox).all().every((m) => m.status === "queued")).toBe(true);
    const sent: string[] = [];
    const transport: MailTransport = {
      kind: "smtp",
      async send(m) {
        sent.push(m.to);
        setMode("safe"); // an admin flips back to safe while the first mail is being sent
      },
    };
    const r = await processOutbox(db, t0, transport, { ROSGRADER_SAFE_MODE: "0" });
    expect(sent).toEqual(["s0@example.test"]);
    expect(r).toMatchObject({ sent: 1, suppressed: 2 });
  });

  it("going live suppresses everything still queued (even allowlisted), audited and counted", async () => {
    enqueueMail(db, "tester@example.test", "grading_reminder", reminder, { env }, t0);
    // an older queued row from before the switch (e.g. created by a pre-fix build)
    db.insert(mailOutbox).values({ toAddress: "late@example.test", template: "grading_reminder", payload: "x", status: "queued", createdAt: t0 }).run();
    const r = goLive(db, admin, { confirm: "LIVE", discardTestGrades: false }, env, t0);
    expect(r.discardedMails).toBe(2);
    expect(db.select().from(mailOutbox).all().every((m) => m.status === "suppressed")).toBe(true);
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("safety.suppress_queued_mail");
    const transport = fakeTransport();
    await processOutbox(db, t0, transport, { ROSGRADER_SAFE_MODE: "0" });
    expect(transport.calls).toBe(0);
  });
});

describe("fix round 1 — item 8: dev captures redact invite tokens too", () => {
  it("the captured message never holds a readable token, unless a dev run opts in", async () => {
    testEnv();
    const db = memoryDb();
    const link = "https://rosgrader.example.test/invite/SECRETTOKEN_abc-123";
    const invite = { link, courseName: null, inviterName: "A", role: "grader" as const, expiresAt: t0.toISOString() };
    enqueueMail(db, "g@example.test", "invite", invite, {}, t0);
    await processOutbox(db, t0, undefined, { NODE_ENV: "test", ROSGRADER_SAFE_MODE: "0" });
    const row = db.select().from(mailOutbox).get()!;
    expect(row.transport).toBe("dev");
    expect(row.devMessage).not.toContain("SECRETTOKEN");
    expect(row.devMessage).toContain("[token hidden]");
    enqueueMail(db, "h@example.test", "invite", invite, {}, t0);
    await processOutbox(db, t0, undefined, { NODE_ENV: "test", ROSGRADER_SAFE_MODE: "0", MAIL_DEV_KEEP_TOKENS: "1" });
    expect(db.select().from(mailOutbox).where(eq(mailOutbox.toAddress, "h@example.test")).get()?.devMessage).toContain("SECRETTOKEN_abc-123");
  });
});

describe("S9 N5: a row is claimed before it is sent", () => {
  const env = { ROSGRADER_SAFE_MODE: "0", ROSGRADER_SAFE_MAIL_TO: "a@example.test,b@example.test,c@example.test" };
  it("a row that Go live suppressed in the middle of a pass is not sent", async () => {
    testEnv();
    const db = memoryDb({ safe: true });
    const admin = { id: insertUser(db, "admin").id, role: "admin" as const };
    for (const to of ["a", "b", "c"]) enqueueMail(db, `${to}@example.test`, "grading_reminder", reminder, { env }, t0);
    const sent: string[] = [];
    const transport: MailTransport = {
      kind: "smtp",
      async send(m) {
        sent.push(m.to);
        // while the first mail is on its way an admin goes live, which suppresses everything still queued
        if (sent.length === 1) goLive(db, admin, { confirm: "LIVE", discardTestGrades: false }, env, t0);
      },
    };
    const r = await processOutbox(db, t0, transport, env);
    expect(sent).toEqual(["a@example.test"]);
    expect(r.sent).toBe(1);
    const rows = db.select().from(mailOutbox).orderBy(mailOutbox.id).all();
    expect(rows.map((m) => m.status)).toEqual(["sent", "suppressed", "suppressed"]);
  });

  it("two overlapping passes send each row once", async () => {
    testEnv();
    const db = memoryDb();
    for (const to of ["a", "b", "c"]) enqueueMail(db, `${to}@example.test`, "grading_reminder", reminder, { env: { ROSGRADER_SAFE_MODE: "0" } }, t0);
    const sent: string[] = [];
    const transport: MailTransport = { kind: "smtp", async send(m) { await new Promise((r) => setTimeout(r, 5)); sent.push(m.to); } };
    const live = { ROSGRADER_SAFE_MODE: "0" };
    await Promise.all([processOutbox(db, t0, transport, live), processOutbox(db, t0, transport, live)]);
    expect(sent.sort()).toEqual(["a@example.test", "b@example.test", "c@example.test"]);
  });

  it("a row left 'sending' by a crashed pass is queued again after ten minutes", async () => {
    testEnv();
    const db = memoryDb();
    enqueueMail(db, "a@example.test", "grading_reminder", reminder, { env: { ROSGRADER_SAFE_MODE: "0" } }, t0);
    const live = { ROSGRADER_SAFE_MODE: "0" };
    db.update(mailOutbox).set({ status: "sending", nextAttemptAt: t0 }).run();
    const transport = fakeTransport();
    await processOutbox(db, new Date(t0.getTime() + 5 * MIN), transport, live);
    expect(transport.calls).toBe(0); // still plausibly in flight
    await processOutbox(db, new Date(t0.getTime() + 11 * MIN), transport, live);
    expect(transport.calls).toBe(1);
  });
});
