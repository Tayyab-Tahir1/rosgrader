import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { config, proxy } from "./proxy";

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
    for (const path of ["/login", "/login/forgot", "/invite/abc", "/password/abc", "/not-invited", "/about", "/mockup/queue", "/logout", "/healthz", "/"]) {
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

describe("proxy: installable app and static files (S13)", () => {
  // Next compiles the matcher like a plain regex anchored at both ends (no named params are used).
  const matched = (p: string) => new RegExp(`^${(config.matcher as string[])[0]}$`).test(p);

  it("only real static locations skip the proxy; a made-up .png/.svg under /admin still goes through the gate", () => {
    for (const p of ["/_next/static/chunks/a.js", "/_next/image", "/favicon.ico", "/icon.svg", "/icons/icon-192.png"]) expect(matched(p), p).toBe(false);
    for (const p of ["/admin/x.png", "/review/1/2/file.svg", "/queue", "/x.jpg", "/icon.svg.png", "/sw.js", "/manifest.webmanifest"]) expect(matched(p), p).toBe(true);
    const res = proxy(request("/admin/x.png"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toMatch(/\/login\?next=%2Fadmin%2Fx\.png/);
  });

  it("serves the manifest and the service worker without a session, the worker never from the HTTP cache", () => {
    expect(proxy(request("/manifest.webmanifest")).headers.get("location")).toBeNull();
    const sw = proxy(request("/sw.js"));
    expect(sw.headers.get("location")).toBeNull();
    expect(sw.headers.get("cache-control")).toBe("no-cache");
    expect(proxy(request("/sw.js/x")).headers.get("location")).toMatch(/\/login/);
    expect(proxy(request("/manifest.webmanifest.evil")).headers.get("location")).toMatch(/\/login/);
  });

  it("serves the demo videos for the public About page without a session — those exact files only", () => {
    for (const name of ["admin", "grader"])
      for (const ext of ["mp4", "vtt", "jpg"]) expect(proxy(request(`/demo/${name}.${ext}`)).headers.get("location"), `${name}.${ext}`).toBeNull();
    for (const p of ["/demo", "/demo/", "/demo/other.mp4", "/demo/admin.mp4.evil", "/demo/../admin"]) expect(proxy(request(p)).headers.get("location"), p).toMatch(/\/login/);
  });

  it("never sends Clear-Site-Data (in real Chrome it can hold the sign-out redirect back for a long time)", () => {
    for (const p of ["/login?signedout=1", "/login", "/logout", "/sw.js", "/manifest.webmanifest"]) expect(proxy(request(p)).headers.get("clear-site-data"), p).toBeNull();
    const rsc = new NextRequest(new URL("/login?signedout=1", "http://localhost:3000"), { headers: { RSC: "1" } });
    expect(proxy(rsc).headers.get("clear-site-data")).toBeNull();
  });
});
