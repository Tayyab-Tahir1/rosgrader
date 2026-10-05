import { beforeAll, describe, expect, it } from "vitest";
import { encrypt } from "@/lib/crypto";
import { testEnv } from "@/test/helpers";
import { sealAttempt } from "../uniid/attempt-cookie";
import { openStep, sealStep, stepCookieDeletion, stepCookieName, stepCookieOptions } from "./step-cookie";

beforeAll(testEnv);

describe("two-step cookie", () => {
  it("round-trips for 5 minutes, then expires", () => {
    const now = 1_000_000;
    const sealed = sealStep({ userId: 7, fingerprint: "abcd", next: "/queue" }, now);
    expect(openStep(sealed, now + 299_000)).toEqual({ userId: 7, fingerprint: "abcd", next: "/queue" });
    expect(openStep(sealed, now + 301_000)).toBeNull();
    expect(openStep(sealStep({ userId: 7, fingerprint: "abcd" }, now), now)).toEqual({ userId: 7, fingerprint: "abcd" });
  });

  it("refuses tampered values, other kinds sealed with the same key, and junk", () => {
    const now = 1_000_000;
    expect(openStep(undefined, now)).toBeNull();
    expect(openStep("v1.junk", now)).toBeNull();
    expect(openStep(sealStep({ userId: 7, fingerprint: "abcd" }, now).slice(0, -2) + "AA", now)).toBeNull();
    expect(openStep(sealAttempt({ attemptId: "a", email: "x@example.test" }, now), now)).toBeNull();
    expect(openStep(encrypt(JSON.stringify({ userId: 7, fingerprint: "abcd", exp: now + 1000 })), now)).toBeNull();
    expect(openStep(encrypt(JSON.stringify({ kind: "2fa", userId: "7", fingerprint: "abcd", exp: now + 1000 })), now)).toBeNull();
  });

  it("is httpOnly, SameSite=Strict, path / and named rg_2fa outside production", () => {
    expect(stepCookieName()).toBe("rg_2fa");
    expect(stepCookieOptions()).toEqual({ httpOnly: true, secure: false, sameSite: "strict", path: "/", maxAge: 300 });
    expect(stepCookieDeletion()).toEqual({ name: "rg_2fa", httpOnly: true, secure: false, sameSite: "strict", path: "/" });
  });
});
