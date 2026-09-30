import { type LaunchToken, decodeLaunchLink, extractTokenLink, LaunchTokenError, verifyPassport } from "./launch-token";

export type ManualTokenError = "no_link" | "stale_form" | "site_mismatch" | "malformed";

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
