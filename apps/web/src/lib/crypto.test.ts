import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decrypt, encrypt, randomToken, sha256 } from "./crypto";

const KEY_A = randomBytes(32).toString("base64");
const KEY_B = randomBytes(32).toString("base64");

describe("crypto", () => {
  const original = process.env.ROSGRADER_SECRET_KEY;
  beforeEach(() => {
    process.env.ROSGRADER_SECRET_KEY = KEY_A;
  });
  afterEach(() => {
    process.env.ROSGRADER_SECRET_KEY = original;
  });

  it("round-trips plaintext through the v1 envelope", () => {
    const sealed = encrypt("moodle-token-äö-123");
    expect(sealed).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(decrypt(sealed)).toBe("moodle-token-äö-123");
  });

  it("uses a fresh IV for every encryption", () => {
    expect(encrypt("same")).not.toBe(encrypt("same"));
  });

  it("round-trips the empty string", () => {
    expect(decrypt(encrypt(""))).toBe("");
  });

  it("detects a tampered ciphertext", () => {
    const [v, iv, tag, ct] = encrypt("secret value").split(".");
    const flipped = Buffer.from(ct, "base64url");
    flipped[0] ^= 0xff;
    const tampered = [v, iv, tag, flipped.toString("base64url")].join(".");
    expect(() => decrypt(tampered)).toThrow();
  });

  it("detects a tampered auth tag", () => {
    const [v, iv, tag, ct] = encrypt("secret value").split(".");
    const badTag = Buffer.from(tag, "base64url");
    badTag[3] ^= 0x01;
    expect(() => decrypt([v, iv, badTag.toString("base64url"), ct].join("."))).toThrow();
  });

  it("rejects a truncated auth tag or a wrong-length IV", () => {
    const [v, iv, tag, ct] = encrypt("secret value").split(".");
    const shortTag = Buffer.from(tag, "base64url").subarray(0, 8).toString("base64url");
    expect(() => decrypt([v, iv, shortTag, ct].join("."))).toThrow();
    const shortIv = Buffer.from(iv, "base64url").subarray(0, 8).toString("base64url");
    expect(() => decrypt([v, shortIv, tag, ct].join("."))).toThrow();
  });

  it("fails to decrypt with the wrong key", () => {
    const sealed = encrypt("secret value");
    process.env.ROSGRADER_SECRET_KEY = KEY_B;
    expect(() => decrypt(sealed)).toThrow();
  });

  it("rejects unknown envelope versions and malformed input", () => {
    expect(() => decrypt("v2.a.b.c")).toThrow(/envelope/);
    expect(() => decrypt("not-an-envelope")).toThrow(/envelope/);
  });

  it("refuses a missing or wrong-length key", () => {
    process.env.ROSGRADER_SECRET_KEY = "";
    expect(() => encrypt("x")).toThrow(/ROSGRADER_SECRET_KEY/);
    process.env.ROSGRADER_SECRET_KEY = randomBytes(16).toString("base64");
    expect(() => encrypt("x")).toThrow(/32 bytes/);
  });

  it("generates base64url random tokens of the requested size", () => {
    const token = randomToken();
    expect(token).toMatch(/^[\w-]+$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(Buffer.from(randomToken(16), "base64url")).toHaveLength(16);
    expect(randomToken()).not.toBe(token);
  });

  it("hashes with sha256 to hex", () => {
    expect(sha256("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});
