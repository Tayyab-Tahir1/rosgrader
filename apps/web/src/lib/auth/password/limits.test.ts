import { beforeEach, describe, expect, it } from "vitest";
import { passwordLimiter, resetPasswordLimits } from "./limits";

beforeEach(resetPasswordLimits);

describe("password limiters", () => {
  it("cap each kind at its own budget and are process-wide singletons", () => {
    const now = 1_000_000;
    for (const [name, limit] of [["signInClient", 20], ["signInLogin", 10], ["code", 5], ["forgotClient", 5], ["forgotLogin", 3], ["setupConfirm", 10]] as const) {
      for (let i = 0; i < limit; i++) expect(passwordLimiter(name).take("k", now)).toBe(0);
      expect(passwordLimiter(name).take("k", now)).toBeGreaterThan(0);
      expect(passwordLimiter(name).take("other", now)).toBe(0);
    }
  });

  it("frees the code limit after 5 minutes and the forgot limit after an hour", () => {
    const now = 1_000_000;
    for (let i = 0; i < 5; i++) passwordLimiter("code").take("u", now);
    expect(passwordLimiter("code").take("u", now + 299_000)).toBeGreaterThan(0);
    expect(passwordLimiter("code").take("u", now + 301_000)).toBe(0);
    for (let i = 0; i < 3; i++) passwordLimiter("forgotLogin").take("l", now);
    expect(passwordLimiter("forgotLogin").take("l", now + 3_599_000)).toBeGreaterThan(0);
    expect(passwordLimiter("forgotLogin").take("l", now + 3_601_000)).toBe(0);
  });
});
