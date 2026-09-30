import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { testEnv } from "@/test/helpers";
import { capabilityReport } from "./capabilities";
import { newPassport, signPassport } from "./launch-token";
import { resolveManualToken } from "./manual";
import type { ResolvedIdentity } from "./moodle-identity";

const WWW = "https://moodle.example.test";
const link = (passport: string) =>
  `moodlemobile://token=${Buffer.from(`${createHash("md5").update(WWW + passport).digest("hex")}:::tok1`).toString("base64")}`;

const resolved = (mobileService: boolean): ResolvedIdentity => ({
  identity: { moodleUserId: 1, username: "u", email: "u@example.test", fullName: "U", moodleToken: "tok1" },
  capabilities: capabilityReport([]),
  mobileService,
});

beforeEach(() => testEnv());

describe("resolveManualToken (item 9)", () => {
  const form = () => {
    const passport = newPassport();
    const expiresAt = Date.now() + 60_000;
    return { pasted: link(passport), passport, expiresAt, signature: signPassport(passport, expiresAt) };
  };

  it("accepts a moodle_mobile_app token and returns the identity", async () => {
    const identity = resolved(true);
    const resolve = vi.fn(async () => identity);
    expect(await resolveManualToken(form(), { wwwroot: WWW, resolve })).toEqual({ ok: true, resolved: identity });
    expect(resolve).toHaveBeenCalledWith("tok1");
  });

  it("refuses a token for another web service (not the Moodle mobile app service)", async () => {
    expect(await resolveManualToken(form(), { wwwroot: WWW, resolve: async () => resolved(false) })).toEqual({ ok: false, error: "wrong_service" });
  });

  it("does not call Moodle for a stale or forged form", async () => {
    const resolve = vi.fn(async () => resolved(true));
    expect(await resolveManualToken({ ...form(), signature: "forged" }, { wwwroot: WWW, resolve })).toEqual({ ok: false, error: "stale_form" });
    expect(resolve).not.toHaveBeenCalled();
  });
});
