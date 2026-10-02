import { describe, expect, it } from "vitest";
import { isSameOrigin, isSameOriginForm } from "./origin";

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

describe("isSameOriginForm (top-level form POSTs from pages with Referrer-Policy: no-referrer)", () => {
  it("accepts a matching Origin, or an opaque one when the browser says the form came from this site", () => {
    expect(isSameOriginForm(req({ origin: "https://rg.example.test", host: "rg.example.test" }))).toBe(true);
    expect(isSameOriginForm(req({ origin: "null", host: "rg.example.test", "sec-fetch-site": "same-origin" }))).toBe(true);
  });

  it("refuses cross-site posts, and an opaque Origin without (or with another) Sec-Fetch-Site", () => {
    expect(isSameOriginForm(req({ origin: "https://evil.example", host: "rg.example.test", "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(isSameOriginForm(req({ origin: "null", host: "rg.example.test" }))).toBe(false);
    expect(isSameOriginForm(req({ origin: "null", host: "rg.example.test", "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(isSameOriginForm(req({ origin: "null", host: "rg.example.test", "sec-fetch-site": "same-site" }))).toBe(false);
  });
});
