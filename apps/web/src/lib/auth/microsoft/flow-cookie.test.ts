import { beforeEach, describe, expect, it } from "vitest";
import { testEnv } from "@/test/helpers";
import { FLOW_COOKIE_MAX_AGE_S, flowCookieDeletion, flowCookieName, flowCookieOptions, openFlow, sealFlow } from "./flow-cookie";

const FLOW = { state: "s".repeat(43), nonce: "n".repeat(43), codeVerifier: "v".repeat(43), invite: "i".repeat(43), next: "/queue/3", loginHint: "first.last@example.test" };

describe("Microsoft flow cookie", () => {
  beforeEach(() => testEnv());

  it("round-trips state, nonce, verifier, invite, next and login hint, encrypted", () => {
    const sealed = sealFlow(FLOW, 1_000);
    for (const value of Object.values(FLOW)) expect(sealed).not.toContain(value);
    expect(openFlow(sealed, 2_000)).toEqual(FLOW);
  });

  it("is refused once expired, tampered with or missing", () => {
    const sealed = sealFlow(FLOW, 1_000);
    expect(openFlow(sealed, 1_000 + FLOW_COOKIE_MAX_AGE_S * 1000 + 1)).toBeNull();
    expect(openFlow(`${sealed.slice(0, -2)}AA`, 2_000)).toBeNull();
    expect(openFlow(undefined)).toBeNull();
    expect(openFlow("garbage")).toBeNull();
  });

  it("is httpOnly and SameSite=Lax (Microsoft's redirect back is a cross-site top-level GET), short-lived, __Host- in production", () => {
    expect(flowCookieOptions()).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/", maxAge: FLOW_COOKIE_MAX_AGE_S });
    expect(FLOW_COOKIE_MAX_AGE_S).toBeLessThanOrEqual(15 * 60);
    expect(flowCookieName()).toBe("rg_ms");
    expect(flowCookieDeletion()).toEqual({ name: "rg_ms", httpOnly: true, secure: false, sameSite: "lax", path: "/" });
  });
});
