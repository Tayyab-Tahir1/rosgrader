import { createHash, randomBytes } from "node:crypto";
import { MOODLE } from "./selectors";

export interface LaunchToken {
  token: string;
  privateToken?: string;
}

export function normalizeWwwroot(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/** Random passport for one launch; Moodle echoes md5(wwwroot + passport) back so the reply can be verified. */
export function newPassport(): string {
  return randomBytes(16).toString("hex");
}

export function launchUrl(wwwroot: string, passport: string): string {
  const params = new URLSearchParams({ service: MOODLE.service, passport, urlscheme: MOODLE.urlScheme });
  return `${normalizeWwwroot(wwwroot)}${MOODLE.launchPath}?${params.toString()}`;
}

export class TokenError extends Error {
  constructor(readonly reason: "not_a_token_link" | "malformed" | "site_mismatch") {
    super(`Launch token rejected: ${reason}`);
    this.name = "TokenError";
  }
}

/**
 * Decode `moodlemobile://token=<base64>` where base64 = `<md5(wwwroot + passport)>:::<wstoken>[:::<privatetoken>]`
 * and verify the site id, so a token minted for another site or another launch is refused.
 */
export function decodeLaunchLink(link: string, wwwroot: string, passport: string): LaunchToken {
  const match = /^([a-z][a-z0-9+.-]*):\/\/token=([A-Za-z0-9+/=_-]+)\s*$/i.exec(link.trim());
  if (!match) throw new TokenError("not_a_token_link");
  const decoded = Buffer.from(match[2].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  const [siteId, token, privateToken] = decoded.split(":::");
  if (!siteId || !token || !/^[a-f0-9]{32}$/i.test(siteId) || !/^[A-Za-z0-9]+$/.test(token)) {
    throw new TokenError("malformed");
  }
  const expected = createHash("md5").update(normalizeWwwroot(wwwroot) + passport, "utf8").digest("hex");
  if (siteId.toLowerCase() !== expected) throw new TokenError("site_mismatch");
  return privateToken ? { token, privateToken } : { token };
}

/** Find the token link in launch.php's HTML variant (`<a id="launchapp" href="moodlemobile://token=…">`). */
export function tokenLinkFromHtml(html: string): string | null {
  const match = /href\s*=\s*["']([a-z][a-z0-9+.-]*:\/\/token=[^"']+)["']/i.exec(html);
  return match ? match[1].replace(/&amp;/g, "&") : null;
}
