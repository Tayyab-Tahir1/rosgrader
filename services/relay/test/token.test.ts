import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decodeLaunchLink, launchUrl, newPassport, TokenError, tokenLinkFromHtml } from "../src/token";

const WWWROOT = "https://moodle.example.test";

function link(site: string, passport: string, rest: string, scheme = "moodlemobile"): string {
  const siteId = createHash("md5").update(site + passport).digest("hex");
  return `${scheme}://token=${Buffer.from(`${siteId}:::${rest}`).toString("base64")}`;
}

describe("launch token", () => {
  it("builds the launch URL with service, passport and scheme", () => {
    const url = new URL(launchUrl(`${WWWROOT}/`, "abc"));
    expect(url.origin + url.pathname).toBe(`${WWWROOT}/admin/tool/mobile/launch.php`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ service: "moodle_mobile_app", passport: "abc", urlscheme: "moodlemobile" });
  });

  it("uses a fresh random passport each time", () => {
    expect(newPassport()).toMatch(/^[a-f0-9]{32}$/);
    expect(newPassport()).not.toBe(newPassport());
  });

  it("decodes token and private token after verifying md5(wwwroot + passport)", () => {
    expect(decodeLaunchLink(link(WWWROOT, "p1", "tok123:::priv456"), WWWROOT, "p1")).toEqual({ token: "tok123", privateToken: "priv456" });
    expect(decodeLaunchLink(link(WWWROOT, "p1", "tok123"), `${WWWROOT}/`, "p1")).toEqual({ token: "tok123" });
  });

  it("refuses a token minted for another site or another passport", () => {
    expect(() => decodeLaunchLink(link("https://evil.example.test", "p1", "tok"), WWWROOT, "p1")).toThrow(TokenError);
    expect(() => decodeLaunchLink(link(WWWROOT, "other", "tok"), WWWROOT, "p1")).toThrow(/site_mismatch/);
  });

  it("refuses malformed links", () => {
    expect(() => decodeLaunchLink("https://moodle.example.test/my/", WWWROOT, "p")).toThrow(/not_a_token_link/);
    expect(() => decodeLaunchLink(`moodlemobile://token=${Buffer.from("garbage").toString("base64")}`, WWWROOT, "p")).toThrow(/malformed/);
    expect(() => decodeLaunchLink(link(WWWROOT, "p", "bad token!"), WWWROOT, "p")).toThrow(/malformed/);
  });

  it("finds the token link in launch.php's HTML variant", () => {
    const l = link(WWWROOT, "p", "tok");
    expect(tokenLinkFromHtml(`<a id="launchapp" href="${l}">Launch</a>`)).toBe(l);
    expect(tokenLinkFromHtml("<p>nothing</p>")).toBeNull();
  });
});
