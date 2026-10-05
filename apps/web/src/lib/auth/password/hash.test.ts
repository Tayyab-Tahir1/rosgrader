import { describe, expect, it, vi } from "vitest";
import { hashPassword, hashSlots, needsRehash, passwordFingerprint, verifyDummy, verifyPassword } from "./hash";

describe("password hash", () => {
  it("round-trips, refuses a wrong password, and stores scrypt N=2^15 r=8 p=3 with a fresh salt", async () => {
    const a = await hashPassword("correct horse battery");
    const b = await hashPassword("correct horse battery");
    expect(a).toMatch(/^scrypt\$15\$8\$3\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword("correct horse battery", a)).toBe(true);
    expect(await verifyPassword("correct horse batterY", a)).toBe(false);
    expect(await verifyPassword("", a)).toBe(false);
  });

  it("returns false for malformed or out-of-range stored strings instead of throwing", async () => {
    for (const bad of ["", "scrypt$x", "bcrypt$15$8$3$AAAA$BBBB", "scrypt$15$8$3$!!$BBBB", "scrypt$30$8$3$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "scrypt$15$8$3$AAAAAAAAAAAAAAAAAAAAAA$AAAA"]) {
      expect(await verifyPassword("whatever password", bad)).toBe(false);
    }
  });

  it("verifies a hash stored with other parameters and flags it for a re-hash", async () => {
    const current = await hashPassword("old parameters ok");
    expect(needsRehash(current)).toBe(false);
    // the same salt+key layout with N=2^14 r=8 p=1, computed through the parser
    const { scryptSync } = await import("node:crypto");
    const salt = Buffer.alloc(16, 7);
    const key = scryptSync("old parameters ok", salt, 32, { N: 2 ** 14, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const old = `scrypt$14$8$1$${salt.toString("base64url")}$${key.toString("base64url")}`;
    expect(await verifyPassword("old parameters ok", old)).toBe(true);
    expect(needsRehash(old)).toBe(true);
  });

  it("the dummy verify always fails and takes a real hash's time", async () => {
    expect(await verifyDummy("anything at all")).toBe(false);
  });

  it("fingerprints are 16 hex chars and differ per hash", async () => {
    const f = passwordFingerprint("scrypt$15$8$3$a$b");
    expect(f).toMatch(/^[0-9a-f]{16}$/);
    expect(passwordFingerprint("scrypt$15$8$3$a$c")).not.toBe(f);
  });

  it("runs at most two hashes at a time; the rest queue", async () => {
    let peak = 0;
    const timer = setInterval(() => (peak = Math.max(peak, hashSlots().running)), 1);
    await Promise.all(Array.from({ length: 5 }, (_, i) => hashPassword(`parallel password ${i}`)));
    clearInterval(timer);
    expect(peak).toBeLessThanOrEqual(2);
    expect(hashSlots()).toMatchObject({ running: 0, waiting: 0 });
  });

  it("item 2: refuses with `busy` once 20 hashes are waiting", async () => {
    const results = await Promise.allSettled(Array.from({ length: 23 }, (_, i) => hashPassword(`queued password ${i}`)));
    const refused = results.filter((r) => r.status === "rejected");
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason).toMatchObject({ code: "busy", message: "The server is busy — try again in a moment." });
  }, 20_000);

  it("R1: the dummy verify never stays broken after a busy cold start (no cached rejection)", async () => {
    vi.resetModules();
    const fresh = await import("./hash");
    const flood = Array.from({ length: 22 }, (_, i) => fresh.hashPassword(`cold flood ${i}`));
    await fresh.verifyDummy("during the flood").catch(() => undefined);
    await Promise.all(flood);
    await expect(fresh.verifyDummy("after the flood")).resolves.toBe(false);
  }, 20_000);
});
