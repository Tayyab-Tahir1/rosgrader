// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { SIGN_OUT_FAILED_URL, SIGN_OUT_TIMEOUT_MS, SIGNED_OUT_URL, signOutAndLeave } from "./sign-out";

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});
const cover = () => document.querySelector('[data-testid="signing-out"]');

describe("signOutAndLeave", () => {
  it("covers the app at once, then ends on a full page load of the signed-out login page once the action resolves", async () => {
    const order: string[] = [];
    const action = vi.fn(async () => {
      order.push(`action (cover: ${cover() !== null})`);
    });
    await signOutAndLeave(action, (url) => order.push(`go ${url}`));
    expect(SIGNED_OUT_URL).toBe("/login?signedout=1");
    expect(order).toEqual(["action (cover: true)", `go ${SIGNED_OUT_URL}`]);
  });

  it("the cover belongs to the page, not to the menu: unmounting React (Escape closes the menu) does not remove it", async () => {
    let finish: () => void = () => undefined;
    const pending = signOutAndLeave(() => new Promise<void>((r) => (finish = r)), () => undefined);
    expect(cover()?.parentElement).toBe(document.body);
    expect(cover()?.getAttribute("role")).toBe("status");
    finish();
    await pending;
  });

  it("a failed action still leaves the app: a full load of the sign-out page with an error, never a throw", async () => {
    const go = vi.fn();
    await expect(signOutAndLeave(() => Promise.reject(new Error("offline")), go)).resolves.toBeUndefined();
    expect(go).toHaveBeenCalledExactlyOnceWith(SIGN_OUT_FAILED_URL);
    expect(SIGN_OUT_FAILED_URL).toBe("/logout?error=1");
  });

  it("a server that never answers: after the timeout it leaves to the sign-out page with an error", async () => {
    vi.useFakeTimers();
    const go = vi.fn();
    const pending = signOutAndLeave(() => new Promise<void>(() => undefined), go);
    await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS - 1);
    expect(go).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(go).toHaveBeenCalledExactlyOnceWith(SIGN_OUT_FAILED_URL);
  });

  it("a second call while one is running does nothing", async () => {
    const go = vi.fn();
    const action = vi.fn(() => Promise.resolve());
    await Promise.all([signOutAndLeave(action, go), signOutAndLeave(action, go)]);
    expect(action).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledTimes(1);
  });
});
