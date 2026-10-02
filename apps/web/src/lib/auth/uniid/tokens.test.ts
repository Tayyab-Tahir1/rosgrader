import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { testEnv } from "@/test/helpers";
import { ATTEMPT_COOKIE_MAX_AGE_S, openAttempt, sealAttempt } from "./attempt-cookie";
import { decodeLaunchLink, extractTokenLink, launchUrl, newPassport, signPassport } from "./launch-token";
import { verifyManualLink } from "./manual";

const WWW = "https://moodle.example.test";
const link = (site: string, passport: string, rest = "tok1:::priv1") =>
  `moodlemobile://token=${Buffer.from(`${createHash("md5").update(site + passport).digest("hex")}:::${rest}`).toString("base64")}`;

beforeEach(() => testEnv());

describe("launch token (web copy)", () => {
  it("round-trips a link for the configured site and passport", () => {
    const p = newPassport();
    expect(decodeLaunchLink(link(WWW, p), WWW, p)).toEqual({ token: "tok1", privateToken: "priv1" });
    expect(() => decodeLaunchLink(link("https://evil.example.test", p), WWW, p)).toThrow(/site_mismatch/);
    expect(launchUrl(`${WWW}/`, p)).toBe(`${WWW}/admin/tool/mobile/launch.php?service=moodle_mobile_app&passport=${p}&urlscheme=moodlemobile`);
  });

  it("extracts the link from a pasted console line", () => {
    const l = link(WWW, "p");
    expect(extractTokenLink(`Failed to launch '${l}' because the scheme does not have a registered handler.`)).toBe(l);
    expect(extractTokenLink("nothing here")).toBeNull();
  });
});

describe("manual token handoff", () => {
  const now = Date.parse("2026-10-01T10:00:00Z");
  const form = (pasted: string, passport: string, expiresAt = now + 60_000) => ({ pasted, passport, expiresAt, signature: signPassport(passport, expiresAt) });

  it("accepts a link minted for this site and this form's passport", () => {
    const p = newPassport();
    expect(verifyManualLink(form(link(WWW, p), p), WWW, now)).toEqual({ ok: true, token: { token: "tok1", privateToken: "priv1" } });
  });

  it("rejects forged, expired or foreign links", () => {
    const p = newPassport();
    expect(verifyManualLink({ ...form(link(WWW, p), p), signature: "forged" }, WWW, now)).toEqual({ ok: false, error: "stale_form" });
    expect(verifyManualLink(form(link(WWW, p), p, now - 1), WWW, now)).toEqual({ ok: false, error: "stale_form" });
    expect(verifyManualLink(form(link("https://evil.example.test", p), p), WWW, now)).toEqual({ ok: false, error: "site_mismatch" });
    expect(verifyManualLink(form("hello", p), WWW, now)).toEqual({ ok: false, error: "no_link" });
    const other = newPassport();
    expect(verifyManualLink(form(link(WWW, other), p), WWW, now)).toEqual({ ok: false, error: "site_mismatch" });
  });
});

describe("attempt cookie", () => {
  it("is encrypted, carries invite + next, and expires", () => {
    const now = Date.now();
    const sealed = sealAttempt({ attemptId: "att1", email: "a@example.test", invite: "inv-token", next: "/queue" }, now);
    expect(sealed).not.toContain("att1");
    expect(sealed).not.toContain("inv-token");
    expect(openAttempt(sealed, now)).toEqual({ attemptId: "att1", email: "a@example.test", invite: "inv-token", next: "/queue" });
    expect(openAttempt(sealed, now + ATTEMPT_COOKIE_MAX_AGE_S * 1000 + 1)).toBeNull();
    expect(openAttempt(`${sealed.slice(0, -2)}xx`, now)).toBeNull();
    expect(openAttempt(undefined, now)).toBeNull();
    const connect = sealAttempt({ attemptId: "att2", email: "a@example.test", purpose: "connect", userId: 7 }, now);
    expect(openAttempt(connect, now)).toEqual({ attemptId: "att2", email: "a@example.test", purpose: "connect", userId: 7 });
  });
});
