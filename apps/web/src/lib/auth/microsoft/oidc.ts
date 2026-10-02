import * as client from "openid-client";
import type { MicrosoftConfig } from "./config";

/** What the browser's flow cookie remembers between /login/microsoft and the callback. */
export interface FlowState {
  state: string;
  nonce: string;
  codeVerifier: string;
  invite?: string;
  next?: string;
  /** The email typed on the password form (hand-off only). */
  loginHint?: string;
}

/** The verified Microsoft account. Microsoft's access and refresh tokens are never kept, only this. */
export interface MicrosoftIdentity {
  oid: string;
  tid: string;
  /** preferred_username (the UPN for work accounts), lower-cased. */
  upn: string;
  email: string | null;
  name: string;
}

export const MS_ERROR_CODES = ["cancelled", "admin_approval", "wrong_tenant", "expired_state", "invalid_token", "failed", "unavailable", "rate_limited"] as const;
export type MicrosoftErrorCode = (typeof MS_ERROR_CODES)[number];

export type CompleteResult = { ok: true; identity: MicrosoftIdentity } | { ok: false; code: MicrosoftErrorCode };

const SCOPE = "openid profile email";
/** Seconds per request to Microsoft (discovery, keys, token). */
const TIMEOUT_S = 10;

const discovered = new Map<string, Promise<client.Configuration>>();

/** Tests only: forget cached discovery documents. */
export function resetDiscovery(): void {
  discovered.clear();
}

/** The tenant's OpenID configuration, discovered once per process (and again after a failure). */
function configuration(cfg: MicrosoftConfig): Promise<client.Configuration> {
  const key = `${cfg.issuer}|${cfg.clientId}`;
  let pending = discovered.get(key);
  if (!pending) {
    pending = client.discovery(new URL(cfg.issuer), cfg.clientId, { client_secret: cfg.clientSecret }, client.ClientSecretPost(cfg.clientSecret), {
      // Also verify the ID token's signature against the tenant's published keys (openid-client otherwise trusts the
      // TLS connection to the token endpoint alone, OIDC Core 3.1.3.7).
      execute: [client.enableNonRepudiationChecks, ...(cfg.allowHttp ? [client.allowInsecureRequests] : [])],
      timeout: TIMEOUT_S,
    });
    discovered.set(key, pending);
    pending.catch(() => discovered.delete(key));
  }
  return pending;
}

/**
 * The Microsoft authorization URL (code flow, PKCE S256, state, nonce, query response) and the secrets the callback
 * needs. With `loginHint` (the hand-off) the account is pre-filled and the account picker skipped.
 */
export async function beginSignIn(
  cfg: MicrosoftConfig,
  opts: { loginHint?: string; invite?: string; next?: string },
): Promise<{ url: URL; flow: FlowState }> {
  const config = await configuration(cfg);
  const codeVerifier = client.randomPKCECodeVerifier();
  const flow: FlowState = {
    state: client.randomState(),
    nonce: client.randomNonce(),
    codeVerifier,
    ...(opts.invite ? { invite: opts.invite } : {}),
    ...(opts.next ? { next: opts.next } : {}),
    ...(opts.loginHint ? { loginHint: opts.loginHint } : {}),
  };
  const params: Record<string, string> = {
    response_type: "code",
    redirect_uri: cfg.redirectUri,
    scope: SCOPE,
    response_mode: "query",
    code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
    code_challenge_method: "S256",
    state: flow.state,
    nonce: flow.nonce,
    ...(opts.loginHint ? { login_hint: opts.loginHint } : { prompt: "select_account" }),
  };
  return { url: client.buildAuthorizationUrl(config, params), flow };
}

/** Microsoft's error redirect → our code. AADSTS numbers are in error_description. */
export function mapAuthorizationError(error: string, description: string): MicrosoftErrorCode {
  if (/AADSTS(90094|65001)\b/.test(description)) return "admin_approval";
  if (/AADSTS(50020|500200|90072)\b/.test(description)) return "wrong_tenant";
  if (error === "access_denied") return "cancelled";
  return "failed";
}

function findInChain(error: unknown): { code?: string; claim?: string } {
  let current: unknown = error;
  const found: { code?: string; claim?: string } = {};
  for (let depth = 0; current && typeof current === "object" && depth < 5; depth += 1) {
    const e = current as { code?: unknown; claim?: unknown; cause?: unknown };
    if (!found.code && typeof e.code === "string" && e.code.startsWith("OAUTH_")) found.code = e.code;
    if (!found.claim && typeof e.claim === "string") found.claim = e.claim;
    current = e.cause;
  }
  return found;
}

function mapGrantError(error: unknown): MicrosoftErrorCode {
  if (error instanceof client.ResponseBodyError) return "failed";
  const { code, claim } = findInChain(error);
  if (code === "OAUTH_JWT_CLAIM_COMPARISON_FAILED" && claim === "iss") return "wrong_tenant";
  // Claim, timestamp and key failures, and a bad signature (reported as an invalid response).
  if (code && /^OAUTH_(JWT_|KEY_SELECTION|INVALID_RESPONSE)/.test(code)) return "invalid_token";
  if (error instanceof TypeError || (error instanceof Error && /fetch failed|timeout|aborted/i.test(error.message))) return "unavailable";
  return "failed";
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/**
 * Not a member of the tenant: the optional `acct` claim says so (0 = member), or Entra names a guest's home identity
 * provider (`idp`) or gives it a `#EXT#` UPN.
 */
function isGuest(claims: Record<string, unknown>, issuer: string, upn: string): boolean {
  if (claims.acct !== undefined && String(claims.acct) !== "0") return true;
  const idp = text(claims.idp);
  return (idp !== "" && idp !== issuer) || upn.includes("#ext#");
}

/**
 * The callback: check `state`, redeem the code (PKCE, client secret) and verify the ID token with openid-client
 * (signature against the tenant's keys, issuer, audience, nonce, expiry), then require the tenant id. Only the
 * identity leaves this function.
 */
export async function completeSignIn(cfg: MicrosoftConfig, params: URLSearchParams, flow: FlowState): Promise<CompleteResult> {
  const error = params.get("error");
  if (error) return { ok: false, code: mapAuthorizationError(error, params.get("error_description") ?? "") };
  const code = params.get("code");
  if (params.get("state") !== flow.state) return { ok: false, code: "expired_state" };
  if (!code) return { ok: false, code: "failed" };
  const current = new URL(cfg.redirectUri);
  current.searchParams.set("code", code);
  current.searchParams.set("state", flow.state);
  const iss = params.get("iss");
  if (iss) current.searchParams.set("iss", iss);
  let claims: client.IDToken | undefined;
  try {
    const config = await configuration(cfg);
    const tokens = await client.authorizationCodeGrant(config, current, {
      pkceCodeVerifier: flow.codeVerifier,
      expectedState: flow.state,
      expectedNonce: flow.nonce,
      idTokenExpected: true,
    });
    claims = tokens.claims();
  } catch (failure) {
    return { ok: false, code: mapGrantError(failure) };
  }
  if (!claims) return { ok: false, code: "invalid_token" };
  if (claims.iss !== cfg.issuer || text(claims.tid).toLowerCase() !== cfg.tenantId) return { ok: false, code: "wrong_tenant" };
  const oid = text(claims.oid);
  const upn = (text(claims.preferred_username) || text(claims.upn)).toLowerCase();
  if (!oid || !upn) return { ok: false, code: "invalid_token" };
  // Guests carry addresses chosen outside the tenant, so they never match an invite or account here.
  if (isGuest(claims, cfg.issuer, upn)) return { ok: false, code: "wrong_tenant" };
  const email = text(claims.email).toLowerCase() || null;
  return { ok: true, identity: { oid, tid: cfg.tenantId, upn, email, name: text(claims.name) || upn } };
}
