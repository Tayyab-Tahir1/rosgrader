import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { proxy } from "./proxy";

function request(path: string, method = "GET", cookie?: string) {
  const headers = new Headers(cookie ? { cookie: `rg_session=${cookie}` } : {});
  return new NextRequest(new URL(path, "http://localhost:3000"), { method, headers });
}

describe("proxy", () => {
  it("sends cookie-less requests for app pages to /login with next", () => {
    const res = proxy(request("/admin/users?tab=invites"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost:3000/login?next=%2Fadmin%2Fusers%3Ftab%3Dinvites");
  });

  it("lets public pages through without a cookie", () => {
    for (const path of ["/login", "/invite/abc", "/not-invited", "/about", "/mockup/queue", "/logout", "/"]) {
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
});
