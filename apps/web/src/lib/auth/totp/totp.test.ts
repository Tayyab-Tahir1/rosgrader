import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, generateSecret, groupSecret, hotp, otpauthUri, totpCode, verifyTotp } from "./totp";

// RFC 6238 Appendix B, SHA-1: seed "12345678901234567890"
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890", "ascii"));
const VECTORS: [number, string][] = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

describe("TOTP", () => {
  it("matches the RFC 6238 SHA-1 vectors (8 digits) and truncates to 6", () => {
    for (const [seconds, code] of VECTORS) {
      expect(hotp(base32Decode(RFC_SECRET), Math.floor(seconds / 30), 8)).toBe(code);
      expect(totpCode(RFC_SECRET, new Date(seconds * 1000))).toBe(code.slice(2));
    }
  });

  it("base32 round-trips, ignores spaces and case, and a secret is 20 random bytes", () => {
    const secret = generateSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(secret)).toHaveLength(20);
    expect(generateSecret()).not.toBe(secret);
    expect(base32Decode(groupSecret(secret).toLowerCase())).toEqual(base32Decode(secret));
    expect(groupSecret("ABCDEFGHIJKL")).toBe("ABCD EFGH IJKL");
  });

  it("accepts the current step ±1, refuses further ones, and returns the matched step", () => {
    const at = new Date(1_234_567_890_000);
    const step = Math.floor(1_234_567_890 / 30);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, at), at, null)).toBe(step);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, new Date(at.getTime() - 30_000)), at, null)).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, new Date(at.getTime() + 30_000)), at, null)).toBe(step + 1);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, new Date(at.getTime() - 60_000)), at, null)).toBeNull();
    expect(verifyTotp(RFC_SECRET, " 005 924 ", at, null)).toBe(step);
    for (const bad of ["", "12345", "1234567", "abcdef"]) expect(verifyTotp(RFC_SECRET, bad, at, null)).toBeNull();
  });

  it("refuses a step at or before the last used one (no replay)", () => {
    const at = new Date(1_234_567_890_000);
    const step = Math.floor(1_234_567_890 / 30);
    const code = totpCode(RFC_SECRET, at);
    expect(verifyTotp(RFC_SECRET, code, at, step)).toBeNull();
    expect(verifyTotp(RFC_SECRET, code, at, step - 1)).toBe(step);
  });

  it("builds an otpauth URI with issuer ROSGrader", () => {
    const uri = otpauthUri("ABCDEFGH", "jane.doe@example.test");
    expect(uri).toBe("otpauth://totp/ROSGrader:jane.doe%40example.test?secret=ABCDEFGH&issuer=ROSGrader&algorithm=SHA1&digits=6&period=30");
  });
});
