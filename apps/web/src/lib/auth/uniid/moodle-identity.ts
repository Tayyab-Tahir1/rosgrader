import type { MoodleCapabilities } from "@/lib/db/schema";
import type { VerifiedIdentity } from "../types";
import { capabilityReport } from "./capabilities";

export type MoodleIdentityErrorCode = "invalid_token" | "site_mismatch" | "no_email" | "unreachable" | "bad_response";

export class MoodleIdentityError extends Error {
  constructor(readonly code: MoodleIdentityErrorCode) {
    super(`Moodle identity could not be resolved: ${code}`);
    this.name = "MoodleIdentityError";
  }
}

export interface ResolvedIdentity {
  identity: VerifiedIdentity;
  capabilities: MoodleCapabilities;
  /** The token belongs to Moodle's official mobile-app service (its site info lists tool_mobile functions). */
  mobileService: boolean;
}

/** Part of `moodle_mobile_app` and of no other standard service. */
export const MOBILE_SERVICE_MARKER = "tool_mobile_get_config";

interface SiteInfo {
  userid?: unknown;
  username?: unknown;
  fullname?: unknown;
  siteurl?: unknown;
  functions?: { name?: unknown }[];
}

type Fetch = typeof fetch;

async function callWs(baseUrl: string, token: string, fn: string, params: Record<string, string>, fetchImpl: Fetch): Promise<unknown> {
  const body = new URLSearchParams({ wstoken: token, wsfunction: fn, moodlewsrestformat: "json", ...params });
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/webservice/rest/server.php`, {
      method: "POST",
      body,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new MoodleIdentityError("unreachable");
  }
  if (!response.ok) throw new MoodleIdentityError("unreachable");
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new MoodleIdentityError("bad_response");
  }
  if (data && typeof data === "object" && "exception" in data) {
    const code = (data as { errorcode?: unknown }).errorcode;
    throw new MoodleIdentityError(code === "invalidtoken" || code === "invalidtokens" ? "invalid_token" : "bad_response");
  }
  return data;
}

/**
 * The logins this Moodle account may have been invited or bootstrapped under, lower-cased: the profile email and
 * the Moodle username (Microsoft's login, "uni-id@taltech.ee", can differ from the profile email; the username is
 * not user-editable). Profile email first: it wins when two stored users match different entries.
 */
export function identityLogins(identity: Pick<VerifiedIdentity, "email" | "username">): string[] {
  const logins = [identity.email, identity.username].map((value) => value.trim().toLowerCase()).filter(Boolean);
  return [...new Set(logins)];
}

const sameSite = (a: string, b: string) => a.replace(/\/+$/, "").toLowerCase() === b.replace(/\/+$/, "").toLowerCase();

/**
 * Who does this Moodle token belong to? `core_webservice_get_site_info` gives the account (id, username, name,
 * available functions); `core_user_get_users_by_field` gives the profile email. The login gate binds the
 * Moodle user id; the email is the Moodle profile email, lower-cased (see `identityLogins` for what else may match).
 */
export async function resolveMoodleIdentity(
  token: string,
  { baseUrl, fetchImpl = fetch, now = new Date() }: { baseUrl: string; fetchImpl?: Fetch; now?: Date },
): Promise<ResolvedIdentity> {
  const site = (await callWs(baseUrl, token, "core_webservice_get_site_info", {}, fetchImpl)) as SiteInfo;
  const userId = site.userid;
  if (typeof userId !== "number" || !Number.isInteger(userId) || userId <= 0 || typeof site.username !== "string") {
    throw new MoodleIdentityError("bad_response");
  }
  if (typeof site.siteurl === "string" && !sameSite(site.siteurl, baseUrl)) throw new MoodleIdentityError("site_mismatch");
  const functions = (site.functions ?? []).map((f) => f.name).filter((n): n is string => typeof n === "string");

  const people = await callWs(baseUrl, token, "core_user_get_users_by_field", { field: "id", "values[0]": String(userId) }, fetchImpl);
  const me = Array.isArray(people) ? (people as { id?: unknown; email?: unknown; fullname?: unknown }[]).find((p) => p.id === userId) : undefined;
  const email = typeof me?.email === "string" ? me.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new MoodleIdentityError("no_email");

  const fullName = typeof site.fullname === "string" && site.fullname.trim() ? site.fullname.trim() : site.username;
  return {
    identity: { moodleUserId: userId, username: site.username, email, fullName, moodleToken: token },
    capabilities: capabilityReport(functions, now),
    mobileService: functions.includes(MOBILE_SERVICE_MARKER),
  };
}
