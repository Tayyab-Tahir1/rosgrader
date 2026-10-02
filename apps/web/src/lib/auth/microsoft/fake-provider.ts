import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * TEST ONLY — a synthetic Microsoft Entra (OpenID Connect) provider on loopback for unit tests and the e2e run:
 * discovery, JWKS, authorize and token endpoints, ID tokens signed RS256 with a throwaway key. Never imported by the
 * app. Accounts are made up from the email they sign in with; nothing here talks to the network.
 */

export const FAKE_TENANT = "11111111-2222-4333-8444-555555555555";
export const FAKE_CLIENT_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
export const FAKE_CLIENT_SECRET = "synthetic-client-secret-0123456789";

export interface FakeAccount {
  email: string;
  /** Defaults: a stable object id derived from the email, the provider's tenant, the email as UPN, a name from it. */
  oid?: string;
  tid?: string;
  upn?: string;
  name?: string;
  /** Omit the email claim (accounts without a mail attribute). */
  noEmail?: boolean;
  /** A B2B guest: Entra adds the home identity provider as `idp`. */
  idp?: string;
  /** The optional `acct` claim: 0 = tenant member, 1 = guest. */
  acct?: number;
}

/** Per-test tampering with the next ID token(s). */
export interface TokenTamper {
  iss?: string;
  aud?: string;
  nonce?: string;
  tid?: string;
  /** Seconds relative to now. */
  expIn?: number;
  /** Sign with another key than the one published in the JWKS. */
  foreignKey?: boolean;
}

interface Grant {
  account: FakeAccount;
  nonce: string;
  challenge: string;
  redirectUri: string;
  clientId: string;
}

export interface AuthorizeRecord {
  params: Record<string, string>;
}

export function fakeOid(email: string): string {
  const h = createHash("sha256").update(`oid:${email.toLowerCase()}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const b64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

export class FakeOidcProvider {
  url = "";
  /** Every authorize request, oldest first (the e2e spec reads `login_hint` and `prompt` from here). */
  readonly authorizeRequests: AuthorizeRecord[] = [];
  /** Token endpoint calls, with the client credentials they carried. */
  tokenRequests = 0;
  tamper: TokenTamper = {};
  /** The next authorize answers with this error instead of a code (e.g. access_denied, AADSTS65001). */
  nextError: { error: string; description: string } | null = null;
  /** Accounts that get extra claims (unknown emails are made up). */
  readonly accounts = new Map<string, FakeAccount>();
  private readonly keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  private readonly foreign = generateKeyPairSync("rsa", { modulusLength: 2048 });
  private readonly kid = randomBytes(6).toString("hex");
  private readonly grants = new Map<string, Grant>();
  private server: Server | null = null;

  constructor(
    readonly tenant = FAKE_TENANT,
    readonly clientId = FAKE_CLIENT_ID,
    readonly clientSecret = FAKE_CLIENT_SECRET,
  ) {}

  /** The authority (= issuer) the app is configured with: `<url>/<tenant>/v2.0`. */
  get authority(): string {
    return `${this.url}/${this.tenant}/v2.0`;
  }

  async start(port = 0): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res).catch(() => this.json(res, { error: "server_error" }, 500)));
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, "127.0.0.1", () => resolve());
    });
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  lastAuthorize(): Record<string, string> | undefined {
    return this.authorizeRequests.at(-1)?.params;
  }

  /**
   * Unit tests: what the browser would get back from Microsoft after signing in as `email` on the authorize URL the
   * app built (redirect target with `code` and `state`, or `error`).
   */
  signIn(authorizeUrl: string | URL, email: string): URL {
    const url = new URL(authorizeUrl);
    this.record(url.searchParams);
    return this.answer(url.searchParams, email);
  }

  private record(params: URLSearchParams): void {
    this.authorizeRequests.push({ params: Object.fromEntries(params) });
  }

  private answer(params: URLSearchParams, email: string): URL {
    const back = new URL(params.get("redirect_uri") ?? "");
    const state = params.get("state");
    if (this.nextError) {
      back.searchParams.set("error", this.nextError.error);
      back.searchParams.set("error_description", this.nextError.description);
      this.nextError = null;
    } else {
      const code = b64url(randomBytes(24));
      const account = this.accounts.get(email.toLowerCase()) ?? { email: email.toLowerCase() };
      this.grants.set(code, {
        account,
        nonce: params.get("nonce") ?? "",
        challenge: params.get("code_challenge") ?? "",
        redirectUri: params.get("redirect_uri") ?? "",
        clientId: params.get("client_id") ?? "",
      });
      back.searchParams.set("code", code);
    }
    if (state !== null) back.searchParams.set("state", state);
    return back;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.url);
    const base = `/${this.tenant}`;
    if (url.pathname === "/health") return this.json(res, { ok: true });
    if (url.pathname === "/_control/authorize-requests") return this.json(res, this.authorizeRequests);
    if (url.pathname === "/_control/reset" && req.method === "POST") {
      this.authorizeRequests.length = 0;
      this.tamper = {};
      this.nextError = null;
      return this.json(res, { ok: true });
    }
    if (url.pathname === `${base}/v2.0/.well-known/openid-configuration`) return this.json(res, this.discovery());
    if (url.pathname === `${base}/discovery/v2.0/keys`) return this.json(res, { keys: [{ ...this.keys.publicKey.export({ format: "jwk" }), kid: this.kid, use: "sig", alg: "RS256" }] });
    if (url.pathname === `${base}/oauth2/v2.0/authorize` && req.method === "GET") {
      this.record(url.searchParams);
      return this.html(res, this.authorizePage(url.searchParams));
    }
    if (url.pathname === `${base}/oauth2/v2.0/authorize` && req.method === "POST") {
      const form = new URLSearchParams(await this.body(req));
      const params = new URLSearchParams(form.get("request") ?? "");
      const target = this.answer(params, form.get("email") ?? "");
      res.writeHead(302, { location: target.href });
      return void res.end();
    }
    if (url.pathname === `${base}/oauth2/v2.0/token` && req.method === "POST") return this.token(res, new URLSearchParams(await this.body(req)));
    return this.json(res, { error: "not_found" }, 404);
  }

  private discovery() {
    const base = `${this.url}/${this.tenant}`;
    return {
      issuer: this.authority,
      authorization_endpoint: `${base}/oauth2/v2.0/authorize`,
      token_endpoint: `${base}/oauth2/v2.0/token`,
      jwks_uri: `${base}/discovery/v2.0/keys`,
      response_types_supported: ["code", "id_token", "code id_token"],
      response_modes_supported: ["query", "fragment", "form_post"],
      subject_types_supported: ["pairwise"],
      id_token_signing_alg_values_supported: ["RS256"],
      scopes_supported: ["openid", "profile", "email", "offline_access"],
      token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
      code_challenge_methods_supported: ["S256"],
      claims_supported: ["sub", "iss", "aud", "exp", "iat", "nonce", "name", "email", "preferred_username", "oid", "tid"],
    };
  }

  /** e2e: Microsoft's page, reduced to one field (pre-filled from `login_hint`) and a button. */
  private authorizePage(params: URLSearchParams): string {
    const hint = escapeHtml(params.get("login_hint") ?? "");
    const request = escapeHtml(params.toString());
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in to your account (synthetic)</title></head>
<body><main><h1>Synthetic Microsoft sign-in</h1>
<form method="post"><input type="hidden" name="request" value="${request}">
<label for="email">Email</label> <input id="email" name="email" type="email" value="${hint}" required>
<button type="submit">Continue to ROSGrader</button></form></main></body></html>`;
  }

  private token(res: ServerResponse, form: URLSearchParams): void {
    this.tokenRequests += 1;
    if (form.get("client_id") !== this.clientId || form.get("client_secret") !== this.clientSecret) {
      return this.json(res, { error: "invalid_client", error_description: "AADSTS7000215: Invalid client secret provided." }, 401);
    }
    const code = form.get("code") ?? "";
    const grant = this.grants.get(code);
    this.grants.delete(code);
    if (!grant || form.get("grant_type") !== "authorization_code" || form.get("redirect_uri") !== grant.redirectUri || grant.clientId !== this.clientId) {
      return this.json(res, { error: "invalid_grant", error_description: "AADSTS70008: The provided authorization code is invalid or has expired." }, 400);
    }
    const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
    if (challenge !== grant.challenge) return this.json(res, { error: "invalid_grant", error_description: "AADSTS501481: The Code_Verifier does not match." }, 400);
    return this.json(res, {
      token_type: "Bearer",
      scope: "openid profile email",
      expires_in: 3600,
      access_token: `synthetic-access-${b64url(randomBytes(12))}`,
      refresh_token: `synthetic-refresh-${b64url(randomBytes(12))}`,
      id_token: this.idToken(grant),
    });
  }

  private idToken(grant: Grant): string {
    const now = Math.floor(Date.now() / 1000);
    const t = this.tamper;
    const a = grant.account;
    const claims: Record<string, unknown> = {
      iss: t.iss ?? this.authority,
      aud: t.aud ?? this.clientId,
      iat: now,
      nbf: now,
      exp: now + (t.expIn ?? 3600),
      nonce: t.nonce ?? grant.nonce,
      sub: b64url(createHash("sha256").update(`sub:${a.email}`).digest()).slice(0, 43),
      oid: a.oid ?? fakeOid(a.email),
      tid: t.tid ?? a.tid ?? this.tenant,
      preferred_username: a.upn ?? a.email,
      name: a.name ?? a.email.split("@")[0].replace(/[._-]+/g, " "),
      ver: "2.0",
      ...(a.noEmail ? {} : { email: a.email }),
      ...(a.idp ? { idp: a.idp } : {}),
      ...(a.acct !== undefined ? { acct: a.acct } : {}),
    };
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: this.kid }));
    const payload = b64url(JSON.stringify(claims));
    const key: KeyObject = t.foreignKey ? this.foreign.privateKey : this.keys.privateKey;
    const signature = sign("sha256", Buffer.from(`${header}.${payload}`), key).toString("base64url");
    return `${header}.${payload}.${signature}`;
  }

  private async body(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  }

  private json(res: ServerResponse, body: unknown, status = 200): void {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  }

  private html(res: ServerResponse, body: string): void {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(body);
  }
}
