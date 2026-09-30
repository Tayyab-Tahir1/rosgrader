import { describe, expect, it } from "vitest";
import { isSameOrigin } from "./origin";

function req(headers: Record<string, string>, url = "https://rg.example.test/api/x") {
  return new Request(url, { method: "POST", headers });
}

describe("isSameOrigin", () => {
  it("accepts an Origin matching the Host header", () => {
    expect(isSameOrigin(req({ origin: "https://rg.example.test", host: "rg.example.test" }))).toBe(true);
  });

  it("prefers X-Forwarded-Host when behind a proxy", () => {
    const r = req({ origin: "https://public.example.test", host: "127.0.0.1:3000", "x-forwarded-host": "public.example.test" });
    expect(isSameOrigin(r)).toBe(true);
  });

  it("rejects a cross-site Origin", () => {
    expect(isSameOrigin(req({ origin: "https://evil.example", host: "rg.example.test" }))).toBe(false);
  });

  it("rejects a missing or opaque Origin", () => {
    expect(isSameOrigin(req({ host: "rg.example.test" }))).toBe(false);
    expect(isSameOrigin(req({ origin: "null", host: "rg.example.test" }))).toBe(false);
  });

  it("accepts the configured base URL origin", () => {
    const r = req({ origin: "https://newpc.example.test:8443", host: "127.0.0.1:7788" });
    expect(isSameOrigin(r, "https://newpc.example.test:8443/")).toBe(true);
  });
});
