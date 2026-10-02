import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog, users } from "@/lib/db/schema";
import { BOOTSTRAP_EMAIL, insertUser, memoryDb, testEnv } from "@/test/helpers";
import { createInvite } from "../invites";
import type { MicrosoftConfig } from "./config";
import { FakeOidcProvider, fakeOid } from "./fake-provider";
import { callbackParams, continuePage, finishMicrosoftSignIn, isNavigation, microsoftCallbackLimiter, notNavigation, startMicrosoftSignIn } from "./handlers";
import { openFlow } from "./flow-cookie";
import { resetDiscovery } from "./oidc";

let provider: FakeOidcProvider;
let cfg: MicrosoftConfig;
let db: Db;

beforeAll(async () => {
  provider = await new FakeOidcProvider().start();
});
afterAll(() => provider.stop());
beforeEach(() => {
  testEnv();
  resetDiscovery();
  provider.tamper = {};
  provider.nextError = null;
  cfg = { tenantId: provider.tenant, clientId: provider.clientId, clientSecret: provider.clientSecret, issuer: provider.authority, redirectUri: "https://rosgrader.example.test/login/microsoft/callback", allowHttp: true };
  db = memoryDb();
});

/** Browser: POST /login/microsoft → Microsoft (signs in as `email`) → GET /login/microsoft/callback with the cookie. */
async function roundTrip(email: string, input: Record<string, unknown> = {}, cookieOverride?: string) {
  const started = await startMicrosoftSignIn(cfg, input);
  const back = provider.signIn(started.location, email);
  return { started, outcome: await finishMicrosoftSignIn(db, cfg, back.searchParams, cookieOverride ?? started.cookie) };
}

describe("Microsoft sign-in round trip", () => {
  it("signs in the bootstrap admin by UPN and goes home", async () => {
    const { outcome } = await roundTrip(BOOTSTRAP_EMAIL);
    const admin = db.select().from(users).get()!;
    expect(outcome).toEqual({ kind: "session", userId: admin.id, redirect: "/admin/overview" });
    expect(admin.msOid).toBe(fakeOid(BOOTSTRAP_EMAIL));
  });

  it("carries the invite through Microsoft and back, and returns to a safe `next`", async () => {
    const boss = insertUser(db, "admin");
    const { link } = createInvite(db, { id: boss.id, role: "admin" }, { role: "grader", boundEmail: "invited.grader@example.test" });
    const invite = link.split("/invite/")[1];
    const { started, outcome } = await roundTrip("invited.grader@example.test", { invite, next: "/queue/7?show=todo" });
    expect(started.location).not.toContain(invite);
    const grader = db.select().from(users).all().find((u) => u.email === "invited.grader@example.test")!;
    expect(outcome).toEqual({ kind: "session", userId: grader.id, redirect: "/queue/7?show=todo" });
  });

  it.each(["//evil.example/", "https://evil.example/", "/\t/evil.example", "javascript:alert(1)"])("never redirects to %s after sign-in", async (next) => {
    insertUser(db, "grader", { email: "g@example.test" });
    const { outcome } = await roundTrip("g@example.test", { next });
    expect(outcome).toMatchObject({ kind: "session", redirect: "/queue" });
  });

  it("refuses an uninvited account with the generic not-invited page", async () => {
    insertUser(db, "admin");
    const { outcome } = await roundTrip("stranger@example.test");
    expect(outcome).toEqual({ kind: "redirect", location: "/not-invited?reason=not_invited" });
  });

  it("stores no access or refresh token from Microsoft anywhere", async () => {
    await roundTrip(BOOTSTRAP_EMAIL);
    const sqlite = (db as unknown as { $client: { prepare(sql: string): { all(): unknown[] } } }).$client;
    const tables = (sqlite.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map((t) => t.name);
    const dump = JSON.stringify(tables.map((t) => sqlite.prepare(`select * from "${t}"`).all()));
    expect(dump).not.toMatch(/synthetic-(access|refresh)/);
    expect(dump).not.toContain(provider.clientSecret);
  });

  it("the hand-off sends login_hint and skips the account picker; a different account is allowed but noted", async () => {
    insertUser(db, "grader", { email: "real@example.test" });
    const { started, outcome } = await roundTrip("real@example.test", { login_hint: "typed@example.test" });
    expect(new URL(started.location).searchParams.get("login_hint")).toBe("typed@example.test");
    expect(new URL(started.location).searchParams.has("prompt")).toBe(false);
    expect(outcome).toMatchObject({ kind: "session" });
    expect(db.select().from(auditLog).all().find((a) => a.action === "login.microsoft")?.meta).toMatchObject({ handoffEmailDiffers: true });
  });

  it("drops a login_hint, invite or next that isn't well-formed", async () => {
    const started = await startMicrosoftSignIn(cfg, { login_hint: "not an email", invite: "short", next: "https://evil.example" });
    expect(new URL(started.location).searchParams.has("login_hint")).toBe(false);
    expect(openFlow(started.cookie)).toEqual({ state: expect.any(String), nonce: expect.any(String), codeVerifier: expect.any(String) });
  });
});

describe("Microsoft callback refusals", () => {
  it.each([
    ["no flow cookie (expired or another browser)", "missing"],
    ["a flow cookie from another sign-in", "other"],
  ])("%s → expired state", async (_label, kind) => {
    const other = await startMicrosoftSignIn(cfg, {});
    const { outcome } = await roundTrip(BOOTSTRAP_EMAIL, {}, kind === "missing" ? "" : other.cookie);
    expect(outcome).toEqual({ kind: "redirect", location: "/login?ms_error=expired_state" });
    expect(db.select().from(users).all()).toHaveLength(0);
  });

  it.each([
    [{ tid: "99999999-2222-4333-8444-555555555555" }, "wrong_tenant"],
    [{ iss: "https://login.microsoftonline.com/99999999-2222-4333-8444-555555555555/v2.0" }, "wrong_tenant"],
    [{ aud: "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee" }, "invalid_token"],
    [{ nonce: "replayed" }, "invalid_token"],
    [{ expIn: -600 }, "invalid_token"],
  ])("token %o → %s, audited, nothing else stored", async (tamper, code) => {
    provider.tamper = tamper;
    const { outcome } = await roundTrip(BOOTSTRAP_EMAIL);
    expect(outcome).toEqual({ kind: "redirect", location: `/login?ms_error=${code}` });
    expect(db.select().from(users).all()).toHaveLength(0);
    expect(db.select().from(auditLog).all()).toEqual([expect.objectContaining({ action: "login.microsoft", actorId: null, meta: { result: "failed", reason: code } })]);
  });

  it("Microsoft's 'needs admin approval' (AADSTS65001) and a cancel get their own messages", async () => {
    provider.nextError = { error: "consent_required", description: "AADSTS65001: The user or administrator has not consented." };
    expect((await roundTrip(BOOTSTRAP_EMAIL)).outcome).toEqual({ kind: "redirect", location: "/login?ms_error=admin_approval" });
    provider.nextError = { error: "access_denied", description: "The user has cancelled." };
    expect((await roundTrip(BOOTSTRAP_EMAIL)).outcome).toEqual({ kind: "redirect", location: "/login?ms_error=cancelled" });
  });

  it("reads only code, state and Microsoft's error fields from the query, each bounded", () => {
    const query = new URLSearchParams({ code: "c", state: "s", session_state: "x", error: "e", error_description: "d", evil: "1", iss: "i" });
    expect([...callbackParams(query).keys()].sort()).toEqual(["code", "error", "error_description", "iss", "state"]);
    expect(callbackParams(new URLSearchParams({ code: "c".repeat(9000), state: "s" })).has("code")).toBe(false);
  });

  it("the callback is rate-limited per client", () => {
    const limiter = microsoftCallbackLimiter();
    const key = `test-${Math.random()}`;
    let wait = 0;
    for (let i = 0; i < 40 && wait === 0; i += 1) wait = limiter.take(key);
    expect(wait).toBeGreaterThan(0);
    expect(limiter.take(`other-${key}`)).toBe(0);
  });
});

describe("continuePage (the POST answer: CSP form-action 'self' would block a redirect to Microsoft)", () => {
  it("navigates top-level with a meta refresh, no script, with a link to click; the URL is escaped", () => {
    const html = continuePage(`https://login.example.test/t/oauth2/v2.0/authorize?a=1&b="2"<x>`);
    expect(html).toContain(`<meta http-equiv="refresh" content="0; url='https://login.example.test/t/oauth2/v2.0/authorize?a=1&amp;b=&quot;2&quot;&lt;x&gt;'">`);
    expect(html).toContain(`<a href="https://login.example.test/t/oauth2/v2.0/authorize?a=1&amp;b=&quot;2&quot;&lt;x&gt;">`);
    expect(html).not.toMatch(/<script/i);
  });
});

describe("isNavigation (rate-limit tokens only for top-level navigations)", () => {
  it("counts a navigation or a request without fetch metadata, never a cross-site image, script or fetch", () => {
    expect(isNavigation(new Headers({ "sec-fetch-mode": "navigate" }))).toBe(true);
    expect(isNavigation(new Headers({ "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }))).toBe(true);
    for (const dest of ["iframe", "frame", "embed", "object", "image"]) expect(isNavigation(new Headers({ "sec-fetch-mode": "navigate", "sec-fetch-dest": dest }))).toBe(false);
    expect(isNavigation(new Headers())).toBe(true);
    for (const mode of ["no-cors", "cors", "same-origin", "websocket"]) expect(isNavigation(new Headers({ "sec-fetch-mode": mode }))).toBe(false);
    expect(notNavigation().status).toBe(400);
  });
});
