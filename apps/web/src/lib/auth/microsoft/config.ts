/**
 * Sign in with Microsoft (Entra ID, OpenID Connect) configuration, from the server environment. The feature is off when
 * anything is missing or invalid; a warning names the key (never a value).
 */
export interface MicrosoftConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  /** The tenant's issuer, which is also the discovery base: `https://login.microsoftonline.com/<tenant>/v2.0`. */
  issuer: string;
  /** `${ROSGRADER_BASE_URL}/login/microsoft/callback`, registered in the app registration. */
  redirectUri: string;
  /** Only the loopback fake provider of the test runs speaks plain http. */
  allowHttp: boolean;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const warned = new Set<string>();

function warnOnce(message: string): null {
  if (!warned.has(message)) {
    warned.add(message);
    console.warn(`Sign in with Microsoft is off: ${message}`);
  }
  return null;
}

function parseIssuer(raw: string, production: boolean): { issuer: string; allowHttp: boolean } | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return warnOnce("MS_AUTHORITY is not a URL");
  }
  const loopbackHttp = url.protocol === "http:" && LOOPBACK.has(url.hostname);
  if (url.protocol !== "https:" && !(loopbackHttp && !production)) return warnOnce("MS_AUTHORITY must be an https URL");
  if (url.search || url.hash || url.username || url.password) return warnOnce("MS_AUTHORITY must be a plain issuer URL");
  return { issuer: url.href.replace(/\/+$/, ""), allowHttp: loopbackHttp };
}

export function microsoftConfig(env: NodeJS.ProcessEnv = process.env): MicrosoftConfig | null {
  const tenantId = env.MS_TENANT_ID?.trim() ?? "";
  const clientId = env.MS_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.MS_CLIENT_SECRET?.trim() ?? "";
  const base = env.ROSGRADER_BASE_URL?.trim() ?? "";
  if (!tenantId || !clientId || !clientSecret || !base) return null;
  if (!GUID.test(tenantId)) return warnOnce("MS_TENANT_ID must be the Directory (tenant) ID, a GUID");
  if (!GUID.test(clientId)) return warnOnce("MS_CLIENT_ID must be the Application (client) ID, a GUID");
  let baseUrl: URL;
  try {
    baseUrl = new URL(base);
  } catch {
    return warnOnce("ROSGRADER_BASE_URL is not a URL");
  }
  const production = env.NODE_ENV === "production";
  const authority = env.MS_AUTHORITY?.trim() || `https://login.microsoftonline.com/${tenantId.toLowerCase()}/v2.0`;
  const parsed = parseIssuer(authority, production);
  if (!parsed) return null;
  const redirectUri = `${baseUrl.origin}/login/microsoft/callback`;
  return { tenantId: tenantId.toLowerCase(), clientId: clientId.toLowerCase(), clientSecret, issuer: parsed.issuer, redirectUri, allowHttp: parsed.allowHttp };
}

export function microsoftEnabled(): boolean {
  return microsoftConfig() !== null;
}
