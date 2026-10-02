import { afterEach, describe, expect, it, vi } from "vitest";
import { LOGIN_ERRORS } from "./messages";
import { METHOD_COOKIE_MAX_AGE_S, methodCookieDeletion, methodCookieName, methodCookieOptions, readMethod, rememberMethod } from "./method-cookie";

function store() {
  const set: { name: string; value: string; options: unknown }[] = [];
  return { set, writer: { set: (name: string, value: string, options: unknown) => set.push({ name, value, options }) } };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("remembered sign-in method (S16)", () => {
  it("holds the method type only: httpOnly, SameSite=Lax, Path=/, 180 days", () => {
    const s = store();
    expect(rememberMethod(s.writer, "sms")).toBe(true);
    expect(s.set).toEqual([{ name: "rg_method", value: "sms", options: { httpOnly: true, secure: false, sameSite: "lax", path: "/", maxAge: 180 * 24 * 60 * 60 } }]);
    expect(METHOD_COOKIE_MAX_AGE_S).toBe(15_552_000);
  });

  it("never stores anything but a known type (labels, ids and numbers are refused)", () => {
    const s = store();
    for (const value of ["Text +372 5555 1234", "OneWaySMS", "", undefined, 3, { type: "sms" }]) expect(rememberMethod(s.writer, value)).toBe(false);
    expect(s.set).toEqual([]);
    expect(readMethod("Text •••")).toBeUndefined();
    expect(readMethod(undefined)).toBeUndefined();
    expect(readMethod("call")).toBe("call");
  });

  it("is cleared with the same attributes (a __Host- cookie in production)", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(methodCookieName()).toBe("__Host-rg_method");
    expect(methodCookieOptions()).toMatchObject({ secure: true, httpOnly: true, sameSite: "lax", path: "/" });
    expect(methodCookieDeletion()).toEqual({ name: "__Host-rg_method", httpOnly: true, secure: true, sameSite: "lax", path: "/" });
  });

  it("is never logged", () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    rememberMethod(store().writer, "push");
    readMethod("push");
    methodCookieDeletion();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

describe("sign-in messages (S16)", () => {
  it("never point to the manual sign-in", () => {
    for (const message of Object.values(LOGIN_ERRORS)) expect(message).not.toMatch(/manual/i);
    expect(LOGIN_ERRORS.needs_browser).toContain("mysignins.microsoft.com/security-info");
  });
});
