import { type LaunchToken, decodeLaunchLink, extractTokenLink, LaunchTokenError, verifyPassport } from "./launch-token";
import { MoodleIdentityError, type ResolvedIdentity } from "./moodle-identity";

export type ManualTokenError = "no_link" | "stale_form" | "site_mismatch" | "malformed";

/**
 * Manual sign-in trusts possession: whoever holds a valid Moodle mobile-app token for an account *is* that account
 * (the same trust the Moodle app itself places in it). Hence the signed, 15-minute passport, the md5 site check,
 * the mobile-service check and a per-client rate limit — and the token is never shown or logged.
 */
export type ManualResolveError = ManualTokenError | "wrong_service" | "invalid_token" | "identity";

export interface ManualForm {
  pasted: string;
  passport: string;
  expiresAt: number;
  signature: string;
}

export async function resolveManualToken(
  form: ManualForm,
  { wwwroot, resolve, now = Date.now() }: { wwwroot: string; resolve: (token: string) => Promise<ResolvedIdentity>; now?: number },
): Promise<{ ok: true; resolved: ResolvedIdentity } | { ok: false; error: ManualResolveError }> {
  const checked = verifyManualLink(form, wwwroot, now);
  if (!checked.ok) return checked;
  let resolved: ResolvedIdentity;
  try {
    resolved = await resolve(checked.token.token);
  } catch (error) {
    return { ok: false, error: error instanceof MoodleIdentityError && error.code === "invalid_token" ? "invalid_token" : "identity" };
  }
  if (!resolved.mobileService) return { ok: false, error: "wrong_service" };
  return { ok: true, resolved };
}

/** Check a pasted `moodlemobile://token=…` link against the signed passport the manual page issued. */
export function verifyManualLink(
  input: { pasted: string; passport: string; expiresAt: number; signature: string },
  wwwroot: string,
  now = Date.now(),
): { ok: true; token: LaunchToken } | { ok: false; error: ManualTokenError } {
  const link = extractTokenLink(input.pasted);
  if (!link) return { ok: false, error: "no_link" };
  if (!verifyPassport(input.passport, input.expiresAt, input.signature, now)) return { ok: false, error: "stale_form" };
  try {
    return { ok: true, token: decodeLaunchLink(link, wwwroot, input.passport) };
  } catch (error) {
    if (error instanceof LaunchTokenError && error.reason === "site_mismatch") return { ok: false, error: "site_mismatch" };
    return { ok: false, error: "malformed" };
  }
}
