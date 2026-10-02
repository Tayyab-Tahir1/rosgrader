import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { decrypt } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { auditLog, moodleConnections, users } from "@/lib/db/schema";
import { BOOTSTRAP_EMAIL, memoryDb, testEnv } from "@/test/helpers";
import { createInvite } from "../invites";
import { capabilityReport } from "./capabilities";
import type { ResolvedIdentity } from "./moodle-identity";
import { RelayClient, type RelayStatus } from "./relay-client";
import { admitRelayIdentity, admitResolved, NotVerifiedError, UniIdRelayProvider } from "./relay-provider";

const SECRET = "s".repeat(40);

/** In-memory stand-in for services/relay's HTTP API. */
function fakeRelay(script: RelayStatus[]) {
  const seen: { method: string; path: string; query: string; secret: string | null; body?: string }[] = [];
  let i = 0;
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const headers = new Headers(init?.headers);
    seen.push({ method: init?.method ?? "GET", path: u.pathname, query: u.search.slice(1), secret: headers.get("x-relay-secret"), body: init?.body as string | undefined });
    if (init?.method === "POST" && u.pathname === "/attempts") return Response.json({ attemptId: "att1" }, { status: 201 });
    if (init?.method === "GET") {
      const status = script[Math.min(i++, script.length - 1)];
      return Response.json({ attemptId: "att1", expiresAt: "2026-10-01T10:03:00Z", status });
    }
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    return Response.json({ result: "accepted" }, { status: 202 });
  }) as typeof fetch;
  return { seen, client: new RelayClient("http://127.0.0.1:7790", SECRET, fetchImpl) };
}

// Moodle usernames are unique per Moodle account: by default derived from the email.
const resolved = (email = "synth@example.test", id = 4242, username = email.split("@")[0]): ResolvedIdentity => ({
  identity: { moodleUserId: id, username, email, fullName: "Synth", moodleToken: "moodle-token-abc" },
  capabilities: capabilityReport(["core_webservice_get_site_info"], new Date("2026-10-01T00:00:00Z")),
  mobileService: true,
});

describe("UniIdRelayProvider", () => {
  it("sends the secret header, maps relay states, resolves the token on done and releases the attempt", async () => {
    const { seen, client } = fakeRelay([
      { state: "starting" },
      { state: "mfa_number", number: "47" },
      { state: "totp_required", retry: true },
      { state: "done", token: "tok", privateToken: "priv" },
    ]);
    const tokens: string[] = [];
    const provider = new UniIdRelayProvider(client, async (t) => {
      tokens.push(t);
      return resolved();
    });
    expect(await provider.start(" Synth@Example.test ", "pw")).toEqual({ ok: true, attemptId: "att1" });
    expect(JSON.parse(seen[0].body!)).toEqual({ email: "synth@example.test", password: "pw" });
    expect((await provider.progress("att1")).progress).toEqual({ state: "working" });
    expect(await provider.progress("att1")).toEqual({ progress: { state: "mfa_number", number: "47" }, expiresAt: "2026-10-01T10:03:00Z" });
    expect((await provider.progress("att1")).progress).toEqual({ state: "totp_required", retry: true, via: "app" });
    const done = await provider.progress("att1");
    expect(done.progress.state).toBe("verified");
    expect(tokens).toEqual(["tok"]);
    expect(seen.every((s) => s.secret === SECRET)).toBe(true);
    expect(seen.at(-1)).toMatchObject({ method: "DELETE", path: "/attempts/att1" });
  });

  it("S16: passes the remembered method, maps the chooser (re-checking options), SMS codes and calls, and forwards a choice", async () => {
    const options = [
      { id: "PhoneAppNotification", type: "push", label: "Approve a request on my Microsoft Authenticator app" },
      { id: "OneWaySMS", type: "sms", label: "Text •••" },
      { id: "FidoKey", type: "other", label: "Use a security key" },
      { id: "bad id\"", type: "sms", label: "x" },
      { id: "TwoWayVoiceMobile", type: "call", label: "C".repeat(200) },
    ];
    const { seen, client } = fakeRelay([
      { state: "choose_method", options: options as never },
      { state: "totp_required", retry: false, via: "sms" },
      { state: "call_wait" },
    ]);
    const provider = new UniIdRelayProvider(client, async () => resolved());
    await provider.start("synth@example.test", "pw", "sms");
    expect(JSON.parse(seen[0].body!)).toEqual({ email: "synth@example.test", password: "pw", preferredMethod: "sms" });
    expect((await provider.progress("att1")).progress).toEqual({
      state: "choose_method",
      options: [options[0], options[1], { id: "TwoWayVoiceMobile", type: "call", label: "C".repeat(80) }],
    });
    expect((await provider.progress("att1")).progress).toEqual({ state: "totp_required", retry: false, via: "sms" });
    expect((await provider.progress("att1")).progress).toEqual({ state: "call_wait" });
    expect(await provider.choose("att1", "OneWaySMS")).toEqual({ result: "accepted" });
    expect(seen.at(-1)).toMatchObject({ method: "POST", path: "/attempts/att1/choose", body: JSON.stringify({ id: "OneWaySMS" }) });
  });

  it("maps a guided step through, asks the relay to skip a screenshot the page already has, and forwards actions", async () => {
    const step = { id: 4, title: "t", headings: ["h"], actions: [], controls: [{ handle: 0, label: "Next", kind: "button" as const }], screenshot: "AAAA" };
    const { seen, client } = fakeRelay([{ state: "guided_step", step }]);
    const provider = new UniIdRelayProvider(client, async () => resolved());
    expect((await provider.progress("att1", 3)).progress).toEqual({ state: "guided_step", step });
    expect(seen.at(-1)?.path).toBe("/attempts/att1");
    expect(seen.at(-1)?.query).toBe("step=3");
    await provider.progress("att1");
    expect(seen.at(-1)?.query).toBe("");
    expect(await provider.guided("att1", { step: 4, handle: 0 })).toBe("accepted");
    expect(seen.at(-1)).toMatchObject({ method: "POST", path: "/attempts/att1/guided", body: JSON.stringify({ step: 4, handle: 0 }) });
  });

  it("maps relay errors, lost attempts and identity failures", async () => {
    const failing = new UniIdRelayProvider(fakeRelay([{ state: "error", code: "bad_credentials", message: "x" }]).client, async () => resolved());
    expect((await failing.progress("att1")).progress).toEqual({ state: "failed", code: "bad_credentials" });
    const consumed = new UniIdRelayProvider(fakeRelay([{ state: "done", consumed: true }]).client, async () => resolved());
    expect((await consumed.progress("att1")).progress).toEqual({ state: "failed", code: "expired" });
    const broken = new UniIdRelayProvider(fakeRelay([{ state: "done", token: "t" }]).client, async () => {
      throw new Error("ws down");
    });
    expect((await broken.progress("att1")).progress).toEqual({ state: "failed", code: "identity_failed" });
    const gone = new UniIdRelayProvider(new RelayClient("http://x", SECRET, (async () => new Response(null, { status: 404 })) as typeof fetch), async () => resolved());
    expect((await gone.progress("att1")).progress).toEqual({ state: "failed", code: "expired" });
    const down = new UniIdRelayProvider(new RelayClient("http://x", SECRET, (async () => { throw new TypeError("refused"); }) as typeof fetch), async () => resolved());
    expect((await down.progress("att1")).progress).toEqual({ state: "failed", code: "relay_unavailable" });
    expect(await down.start("a@example.test", "pw")).toEqual({ ok: false, error: "unavailable" });
  });

  it("maps 429 answers to busy / rate_limited with retry-after", async () => {
    const client = (status: number, body: unknown) => new RelayClient("http://x", SECRET, (async () => Response.json(body, { status })) as typeof fetch);
    expect(await new UniIdRelayProvider(client(429, { error: "busy", retryAfterSec: 10 }), async () => resolved()).start("a@example.test", "p")).toEqual({ ok: false, error: "busy", retryAfterSec: 10 });
    expect(await new UniIdRelayProvider(client(429, { error: "rate_limited", retryAfterSec: 600 }), async () => resolved()).start("a@example.test", "p")).toEqual({ ok: false, error: "rate_limited", retryAfterSec: 600 });
  });

  it("authenticate() returns the identity only for a verified attempt", async () => {
    const ok = new UniIdRelayProvider(fakeRelay([{ state: "done", token: "t" }]).client, async () => resolved());
    expect((await ok.authenticate({ attemptId: "att1" })).moodleUserId).toBe(4242);
    const pending = new UniIdRelayProvider(fakeRelay([{ state: "push_wait" }]).client, async () => resolved());
    await expect(pending.authenticate({ attemptId: "att1" })).rejects.toBeInstanceOf(NotVerifiedError);
  });
});

describe("admitResolved", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("admits the bootstrap admin and keeps their Moodle access as their Moodle connection (encrypted) with the capability report", () => {
    const result = admitResolved(db, resolved(BOOTSTRAP_EMAIL), null, "relay");
    expect(result).toMatchObject({ ok: true, via: "bootstrap" });
    const user = db.select().from(users).where(eq(users.email, BOOTSTRAP_EMAIL)).get()!;
    expect(user.encMoodleToken).toBeNull();
    expect(user.moodleCapabilities?.missing).toContain("mod_assign_save_grade");
    expect(user.adminSince).toBeInstanceOf(Date);
    const connection = db.select().from(moodleConnections).where(eq(moodleConnections.userId, user.id)).get()!;
    expect(connection.encToken).not.toContain("moodle-token-abc");
    expect(decrypt(connection.encToken)).toBe("moodle-token-abc");
    expect(db.select().from(auditLog).all().find((a) => a.action === "moodle.connect")?.meta).toMatchObject({ via: "relay" });
  });

  it("a grader's password sign-in keeps no Moodle token anywhere", () => {
    admitResolved(db, resolved(BOOTSTRAP_EMAIL, 1));
    const admin = db.select().from(users).get()!;
    const { link } = createInvite(db, { id: admin.id, role: "admin" }, { role: "grader" });
    expect(admitResolved(db, resolved("new.grader@example.test", 2), link.split("/invite/")[1], "relay")).toMatchObject({ ok: true, via: "invite" });
    const grader = db.select().from(users).where(eq(users.email, "new.grader@example.test")).get()!;
    expect(grader.encMoodleToken).toBeNull();
    expect(db.select().from(moodleConnections).where(eq(moodleConnections.userId, grader.id)).get()).toBeUndefined();
  });

  it("carries the invite token through, and refuses uninvited people without storing anything", () => {
    admitResolved(db, resolved(BOOTSTRAP_EMAIL, 1));
    const admin = db.select().from(users).get()!;
    expect(admitResolved(db, resolved("stranger@example.test", 2))).toEqual({ ok: false, reason: "not_invited" });
    expect(db.select().from(users).all()).toHaveLength(1);
    const { link } = createInvite(db, { id: admin.id, role: "admin" }, { role: "grader" });
    expect(admitResolved(db, resolved("stranger@example.test", 2), link.split("/invite/")[1])).toMatchObject({ ok: true, via: "invite" });
  });
});

describe("admitResolved for a user who came through Sign in with Microsoft (no Moodle account yet)", () => {
  let db: Db;
  let userId: number;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    const [row] = db
      .insert(users)
      .values({ role: "admin", email: "victim.mail@example.test", username: "victim.upn@example.test", fullName: "Victim", msOid: "00000001-aaaa-4bbb-8ccc-dddddddddddd", adminSince: new Date(1000), createdAt: new Date(1000) })
      .returning()
      .all();
    userId = row.id;
  });

  it("refuses a Moodle account whose profile email collides but whose username is not the UPN, and binds nothing", () => {
    expect(admitResolved(db, resolved("Victim.Mail@example.test", 77, "attacker"), null, "relay")).toEqual({ ok: false, reason: "identity_mismatch", useMicrosoft: true });
    expect(db.select().from(users).where(eq(users.id, userId)).get()?.moodleUserId).toBeNull();
    expect(db.select().from(moodleConnections).all()).toHaveLength(0);
    const refused = db.select().from(auditLog).all().find((a) => a.action === "auth.refused");
    expect(refused?.meta).toMatchObject({ reason: "identity_mismatch", detail: "moodle_username", userId, moodleUserId: 77 });
  });

  it("binds the Moodle account whose username is the UPN, and keeps the admin's connection", () => {
    expect(admitResolved(db, resolved("victim.mail@example.test", 77, "Victim.UPN@example.test"), null, "relay")).toMatchObject({ ok: true, userId });
    expect(db.select().from(users).where(eq(users.id, userId)).get()?.moodleUserId).toBe(77);
    expect(db.select().from(moodleConnections).where(eq(moodleConnections.userId, userId)).get()?.moodleUserId).toBe(77);
  });

  it("finds the user by Moodle username = stored UPN when the Moodle profile email differs, and binds", () => {
    expect(admitResolved(db, resolved("another.mail@example.test", 78, "victim.upn@example.test"), null, "relay")).toMatchObject({ ok: true, userId, via: "existing" });
    expect(db.select().from(users).where(eq(users.id, userId)).get()?.moodleUserId).toBe(78);
    expect(db.select().from(moodleConnections).where(eq(moodleConnections.userId, userId)).get()?.moodleUserId).toBe(78);
  });

  it("refuses the local part of the UPN unless ROSGRADER_MOODLE_USERNAME_LOCALPART=1", () => {
    expect(admitResolved(db, resolved("victim.mail@example.test", 79, "victim.upn"), null, "relay")).toMatchObject({ ok: false, reason: "identity_mismatch" });
    process.env.ROSGRADER_MOODLE_USERNAME_LOCALPART = "1";
    try {
      expect(admitResolved(db, resolved("victim.mail@example.test", 79, "victim.upn"), null, "relay")).toMatchObject({ ok: true, userId });
    } finally {
      delete process.env.ROSGRADER_MOODLE_USERNAME_LOCALPART;
    }
  });
});

describe("admitRelayIdentity (typed email must be the Moodle profile email)", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("refuses when the Moodle profile email differs from the typed one, audits it, stores nothing", () => {
    // Someone signs in with their own Uni-ID but typed the bootstrap email (e.g. after editing their Moodle profile).
    const result = admitRelayIdentity(db, resolved("attacker@example.test", 77), BOOTSTRAP_EMAIL);
    expect(result).toEqual({ ok: false, reason: "typed_email_mismatch" });
    expect(db.select().from(users).all()).toHaveLength(0);
    expect(db.select().from(auditLog).all().map((a) => a.meta)).toEqual([expect.objectContaining({ reason: "typed_email_mismatch" })]);
  });

  it("admits when they match (case-insensitive)", () => {
    expect(admitRelayIdentity(db, resolved(BOOTSTRAP_EMAIL), ` ${BOOTSTRAP_EMAIL.toUpperCase()}`)).toMatchObject({ ok: true, via: "bootstrap" });
  });

  it("admits a typed login equal to the Moodle username when the profile email differs", () => {
    const account = resolved("profile.mail@example.test", 11, "Uni.Id@Example.test");
    expect(admitRelayIdentity(db, account, " uni.id@example.test ")).toEqual({ ok: false, reason: "not_invited" });
    expect(db.select().from(users).all()).toHaveLength(0);
  });

  it("bootstraps the admin whose Microsoft login is the Moodle username, not the profile email", () => {
    const account = resolved("profile.mail@example.test", 12, BOOTSTRAP_EMAIL.toUpperCase());
    expect(admitRelayIdentity(db, account, BOOTSTRAP_EMAIL)).toMatchObject({ ok: true, via: "bootstrap" });
  });

  it("still refuses a typed login that is neither the profile email nor the username", () => {
    const account = resolved("profile.mail@example.test", 13, "uni.id@example.test");
    expect(admitRelayIdentity(db, account, BOOTSTRAP_EMAIL)).toEqual({ ok: false, reason: "typed_email_mismatch" });
  });
});
