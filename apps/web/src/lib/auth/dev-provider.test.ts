import { afterEach, describe, expect, it, vi } from "vitest";
import { DEV_IDENTITIES, DevIdentityProvider, devLoginEnabled } from "./dev-provider";

describe("DevIdentityProvider", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is disabled unless ROSGRADER_DEV_LOGIN=1", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("ROSGRADER_DEV_LOGIN", "0");
    expect(devLoginEnabled()).toBe(false);
    expect(() => new DevIdentityProvider()).toThrow(/ROSGRADER_DEV_LOGIN/);
  });

  it("is impossible in production even when the flag is set", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ROSGRADER_DEV_LOGIN", "1");
    expect(devLoginEnabled()).toBe(false);
    expect(() => new DevIdentityProvider()).toThrow(/production/);
  });

  it("returns a synthetic identity for a listed or typed email", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("ROSGRADER_DEV_LOGIN", "1");
    const provider = new DevIdentityProvider();
    const listed = await provider.authenticate({ email: DEV_IDENTITIES[1].email });
    expect(listed).toEqual(DEV_IDENTITIES[1]);
    const typed = await provider.authenticate({ email: "  Someone.New@Example.test " });
    expect(typed.email).toBe("someone.new@example.test");
    expect(typed.username).toBe("someone.new");
    expect(typed.moodleUserId).toBeGreaterThan(0);
    expect(await provider.authenticate({ email: "someone.new@example.test" })).toEqual(typed);
  });

  it("rejects malformed emails", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("ROSGRADER_DEV_LOGIN", "1");
    await expect(new DevIdentityProvider().authenticate({ email: "nope" })).rejects.toThrow(/email/);
  });

  it("uses only obviously synthetic identities", () => {
    for (const id of DEV_IDENTITIES) {
      expect(id.email).toMatch(/@example\.test$/);
    }
  });
});
