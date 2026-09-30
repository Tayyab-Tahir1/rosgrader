import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Moodle mobile launch tokens (same format the relay verifies, see services/relay/src/token.ts):
 * `moodlemobile://token=<base64(md5(wwwroot + passport):::wstoken[:::privatetoken])>`.
 */
export interface LaunchToken {
  token: string;
  privateToken?: string;
}

export class LaunchTokenError extends Error {
  constructor(readonly reason: "not_a_token_link" | "malformed" | "site_mismatch") {
    super(`Launch token rejected: ${reason}`);
    this.name = "LaunchTokenError";
  }
}

export function newPassport(): string {
  return randomBytes(16).toString("hex");
}

export function launchUrl(wwwroot: string, passport: string): string {
  const params = new URLSearchParams({ service: "moodle_mobile_app", passport, urlscheme: "moodlemobile" });
  return `${wwwroot.replace(/\/+$/, "")}/admin/tool/mobile/launch.php?${params.toString()}`;
}

/** Accepts the bare link or text around it (people paste whole console lines). */
export function extractTokenLink(pasted: string): string | null {
  const match = /moodlemobile:\/\/token=[A-Za-z0-9+/=_-]+/.exec(pasted);
  return match ? match[0] : null;
}

export function decodeLaunchLink(link: string, wwwroot: string, passport: string): LaunchToken {
  const match = /^moodlemobile:\/\/token=([A-Za-z0-9+/=_-]+)$/.exec(link.trim());
  if (!match) throw new LaunchTokenError("not_a_token_link");
  const decoded = Buffer.from(match[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  const [siteId, token, privateToken] = decoded.split(":::");
  if (!siteId || !token || !/^[a-f0-9]{32}$/i.test(siteId) || !/^[A-Za-z0-9]+$/.test(token)) {
    throw new LaunchTokenError("malformed");
  }
  const expected = createHash("md5").update(wwwroot.replace(/\/+$/, "") + passport, "utf8").digest("hex");
  if (siteId.toLowerCase() !== expected) throw new LaunchTokenError("site_mismatch");
  return privateToken ? { token, privateToken } : { token };
}

function hmacKey(): Buffer {
  const raw = process.env.ROSGRADER_SECRET_KEY;
  if (!raw) throw new Error("ROSGRADER_SECRET_KEY is not set");
  return createHash("sha256").update("manual-passport:").update(Buffer.from(raw, "base64")).digest();
}

/** Passports for the manual flow travel through the form; the signature stops forged or stale ones. */
export function signPassport(passport: string, expiresAt: number): string {
  return createHmac("sha256", hmacKey()).update(`${passport}.${expiresAt}`).digest("base64url");
}

export function verifyPassport(passport: string, expiresAt: number, signature: string, now = Date.now()): boolean {
  if (!/^[a-f0-9]{32}$/.test(passport) || !Number.isFinite(expiresAt) || expiresAt < now) return false;
  const expected = Buffer.from(signPassport(passport, expiresAt));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
