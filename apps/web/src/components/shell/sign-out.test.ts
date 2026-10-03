import { describe, expect, it, vi } from "vitest";
import { SIGNED_OUT_URL, SIGN_OUT_FAILED_URL, signOutAndLeave } from "./sign-out";

describe("signOutAndLeave", () => {
  it("ends on a full page load of the signed-out login page once the action resolves", async () => {
    const order: string[] = [];
    const action = vi.fn(async () => {
      order.push("action");
    });
    await signOutAndLeave(action, (url) => order.push(`go ${url}`));
    expect(SIGNED_OUT_URL).toBe("/login?signedout=1");
    expect(order).toEqual(["action", `go ${SIGNED_OUT_URL}`]);
  });

  it("a failed action still leaves the app: a full load of the sign-out page with an error, never a throw", async () => {
    const go = vi.fn();
    await expect(signOutAndLeave(() => Promise.reject(new Error("offline")), go)).resolves.toBeUndefined();
    expect(go).toHaveBeenCalledExactlyOnceWith(SIGN_OUT_FAILED_URL);
    expect(SIGN_OUT_FAILED_URL).toBe("/logout?error=1");
  });
});
