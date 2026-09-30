import { describe, expect, it } from "vitest";
import { buildCsp, directives } from "./csp";

describe("buildCsp", () => {
  it("allows scripts only from self and the request nonce", () => {
    const csp = directives(buildCsp("abc123", { dev: false }));
    expect(csp["script-src"]).toEqual(["'self'", "'nonce-abc123'", "'strict-dynamic'"]);
    expect(csp["script-src"]).not.toContain("'unsafe-inline'");
    expect(csp["object-src"]).toEqual(["'none'"]);
    expect(csp["frame-ancestors"]).toEqual(["'none'"]);
    expect(csp["base-uri"]).toEqual(["'self'"]);
    expect(csp["form-action"]).toEqual(["'self'"]);
    expect(csp["default-src"]).toEqual(["'self'"]);
  });

  it("adds unsafe-eval only in development and upgrade-insecure-requests only in production", () => {
    const dev = directives(buildCsp("n", { dev: true }));
    const prod = directives(buildCsp("n", { dev: false }));
    expect(dev["script-src"]).toContain("'unsafe-eval'");
    expect(prod["script-src"]).not.toContain("'unsafe-eval'");
    expect(prod).toHaveProperty("upgrade-insecure-requests");
    expect(dev).not.toHaveProperty("upgrade-insecure-requests");
  });

  it("is a single header line", () => {
    expect(buildCsp("n", { dev: false })).not.toMatch(/\n/);
  });
});
