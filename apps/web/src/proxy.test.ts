import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { proxy } from "./proxy";

function request(path: string, method = "GET", cookie?: string, name = "rg_session") {
  const headers = new Headers(cookie ? { cookie: `${name}=${cookie}` } : {});
  return new NextRequest(new URL(path, "http://localhost:3000"), { method, headers });
}

describe("proxy", () => {
  it("sends cookie-less requests for app pages to /login with next", () => {
    const res = proxy(request("/admin/users?tab=invites"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost:3000/login?next=%2Fadmin%2Fusers%3Ftab%3Dinvites");
  });

  it("lets public pages through without a cookie", () => {
    for (const path of ["/login", "/invite/abc", "/not-invited", "/about", "/mockup/queue", "/logout", "/healthz", "/"]) {
      expect(proxy(request(path)).headers.get("location")).toBeNull();
    }
  });

  it("slides the session cookie on GET navigations", () => {
    const setCookie = proxy(request("/queue", "GET", "tok")).headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/rg_session=tok/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=lax/i);
  });

  it("never touches the cookie on POSTs, so server actions own login/logout cookies", () => {
    expect(proxy(request("/login", "POST", "old")).headers.get("set-cookie")).toBeNull();
    expect(proxy(request("/admin/users", "POST", "tok")).headers.get("set-cookie")).toBeNull();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the Secure __Host- cookie in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(proxy(request("/queue", "GET", "tok")).headers.get("location")).toMatch(/\/login/);
    const setCookie = proxy(request("/queue", "GET", "tok", "__Host-rg_session")).headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/^__Host-rg_session=tok/);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/Path=\//);
  });
});

describe("proxy CSP", () => {
  it("sends a fresh nonce-based CSP with every page response and forwards the nonce", () => {
    const a = proxy(request("/login"));
    const b = proxy(request("/login"));
    const cspA = a.headers.get("content-security-policy") ?? "";
    expect(cspA).toMatch(/script-src 'self' 'nonce-[\w+/=]+' 'strict-dynamic'/);
    expect(cspA).not.toBe(b.headers.get("content-security-policy"));
    const nonce = /'nonce-([^']+)'/.exec(cspA)?.[1];
    expect(a.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
  });
});
