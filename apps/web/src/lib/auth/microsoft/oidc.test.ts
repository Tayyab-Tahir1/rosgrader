import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MicrosoftConfig } from "./config";
import { FakeOidcProvider, fakeOid } from "./fake-provider";
import { beginSignIn, completeSignIn, resetDiscovery } from "./oidc";

let provider: FakeOidcProvider;
let cfg: MicrosoftConfig;

beforeAll(async () => {
  provider = await new FakeOidcProvider().start();
  cfg = {
    tenantId: provider.tenant,
    clientId: provider.clientId,
    clientSecret: provider.clientSecret,
    issuer: provider.authority,
    redirectUri: "https://rosgrader.example.test/login/microsoft/callback",
    allowHttp: true,
  };
});
afterAll(() => provider.stop());
beforeEach(() => {
  provider.tamper = {};
  provider.nextError = null;
  resetDiscovery();
});

async function roundTrip(email: string, opts: { loginHint?: string } = {}) {
  const { url, flow } = await beginSignIn(cfg, opts);
  const back = provider.signIn(url, email);
  return { flow, back, result: await completeSignIn(cfg, back.searchParams, flow) };
}

describe("beginSignIn", () => {
  it("asks Microsoft for openid profile email with PKCE (S256), state, nonce, query response and the account picker", async () => {
    const { url, flow } = await beginSignIn(cfg, {});
    expect(url.origin + url.pathname).toBe(`${provider.url}/${provider.tenant}/oauth2/v2.0/authorize`);
    const p = url.searchParams;
    expect(p.get("client_id")).toBe(cfg.clientId);
    expect(p.get("response_type")).toBe("code");
    expect(p.get("redirect_uri")).toBe(cfg.redirectUri);
    expect(p.get("scope")).toBe("openid profile email");
    expect(p.get("response_mode")).toBe("query");
    expect(p.get("prompt")).toBe("select_account");
    expect(p.get("code_challenge_method")).toBe("S256");
    expect(p.get("code_challenge")).toMatch(/^[\w-]{43}$/);
    expect(p.get("state")).toBe(flow.state);
    expect(p.get("nonce")).toBe(flow.nonce);
    expect(p.has("login_hint")).toBe(false);
    expect(url.href).not.toContain(flow.codeVerifier);
    expect(url.href).not.toContain(cfg.clientSecret);
  });

  it("the hand-off pre-fills the account with login_hint and skips the account picker", async () => {
    const { url } = await beginSignIn(cfg, { loginHint: "relay.passkey@example.test" });
    expect(url.searchParams.get("login_hint")).toBe("relay.passkey@example.test");
    expect(url.searchParams.has("prompt")).toBe(false);
  });
});

describe("completeSignIn", () => {
  it("returns only the identity (oid, tid, UPN, email, name), never Microsoft's access or refresh token", async () => {
    const { result } = await roundTrip("first.last@example.test");
    expect(result).toEqual({
      ok: true,
      identity: { oid: fakeOid("first.last@example.test"), tid: provider.tenant, upn: "first.last@example.test", email: "first.last@example.test", name: "first last" },
    });
    expect(JSON.stringify(result)).not.toMatch(/synthetic-(access|refresh)/);
  });

  it("a member with acct = 0 signs in", async () => {
    provider.accounts.set("acct.member@example.test", { email: "acct.member@example.test", acct: 0 });
    expect((await roundTrip("acct.member@example.test")).result).toMatchObject({ ok: true });
  });

  it("an account without an email claim still signs in by its UPN", async () => {
    provider.accounts.set("upn.only@example.test", { email: "upn.only@example.test", noEmail: true });
    const { result } = await roundTrip("upn.only@example.test");
    expect(result).toMatchObject({ ok: true, identity: { upn: "upn.only@example.test", email: null } });
  });

  it.each([
    ["a guest whose home account is elsewhere (idp)", { email: "admin.bootstrap@example.test", idp: "https://sts.windows.net/99999999-2222-4333-8444-555555555555/" }],
    ["a guest by UPN (#EXT#)", { email: "outside@example.test", upn: "outside_example.test#ext#@tenant.example.test" }],
    ["a guest by the acct claim (1)", { email: "acct.guest@example.test", acct: 1 }],
  ])("refuses %s as another tenant's account, whatever email it carries", async (_label, account) => {
    provider.accounts.set(account.email, account);
    const { result } = await roundTrip(account.email);
    expect(result).toEqual({ ok: false, code: "wrong_tenant" });
  });

  it.each([
    ["a token of another tenant (tid)", { tid: "99999999-2222-4333-8444-555555555555" }, "wrong_tenant"],
    ["another issuer", { iss: "https://login.microsoftonline.com/99999999-2222-4333-8444-555555555555/v2.0" }, "wrong_tenant"],
    ["a different audience", { aud: "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee" }, "invalid_token"],
    ["a replayed nonce", { nonce: "not-the-nonce" }, "invalid_token"],
    ["an expired ID token", { expIn: -600 }, "invalid_token"],
    ["a signature by a key Microsoft never published", { foreignKey: true }, "invalid_token"],
  ])("refuses %s", async (_label, tamper, code) => {
    provider.tamper = tamper;
    const { result } = await roundTrip("first.last@example.test");
    expect(result).toEqual({ ok: false, code });
  });

  it("refuses a state that is not the one this browser started with", async () => {
    const { url, flow } = await beginSignIn(cfg, {});
    const back = provider.signIn(url, "first.last@example.test");
    back.searchParams.set("state", "forged-state");
    expect(await completeSignIn(cfg, back.searchParams, flow)).toEqual({ ok: false, code: "expired_state" });
  });

  it("refuses a code redeemed with another PKCE verifier", async () => {
    const { url, flow } = await beginSignIn(cfg, {});
    const back = provider.signIn(url, "first.last@example.test");
    expect(await completeSignIn(cfg, back.searchParams, { ...flow, codeVerifier: "x".repeat(64) })).toEqual({ ok: false, code: "failed" });
  });

  it.each([
    [{ error: "access_denied", description: "AADSTS65004: User declined to consent to access the app." }, "cancelled"],
    [{ error: "access_denied", description: "The user has cancelled the flow." }, "cancelled"],
    [{ error: "consent_required", description: "AADSTS65001: The user or administrator has not consented to use the application." }, "admin_approval"],
    [{ error: "access_denied", description: "AADSTS90094: The grant requires admin permission." }, "admin_approval"],
    [{ error: "invalid_request", description: "AADSTS50020: User account from identity provider does not exist in tenant." }, "wrong_tenant"],
    [{ error: "server_error", description: "AADSTS90033: A transient error has occurred." }, "failed"],
  ])("maps Microsoft's error %o", async (nextError, code) => {
    provider.nextError = nextError;
    const { result } = await roundTrip("first.last@example.test");
    expect(result).toEqual({ ok: false, code });
  });

  it("an unreachable provider is 'unavailable', and discovery is retried afterwards", async () => {
    const down = { ...cfg, issuer: "http://127.0.0.1:9/nothing/v2.0" };
    await expect(beginSignIn(down, {})).rejects.toThrow();
    const { result } = await roundTrip("first.last@example.test");
    expect(result.ok).toBe(true);
  });
});
