import { describe, expect, it } from "vitest";
import { Logger, Redactor } from "../src/logger";

describe("Redactor (second line of defence, fix round 1 item 8)", () => {
  it("scrubs the plain and the JSON-escaped form of a secret", () => {
    const r = new Redactor();
    const secret = 'Pa"ss\\word-99';
    r.add(secret);
    const lines: string[] = [];
    new Logger((l) => lines.push(l), r).info("x", { leaked: secret, text: `before ${secret} after` });
    expect(lines[0]).not.toContain("word-99");
    expect(lines[0]).toContain("[redacted]");
    expect(r.scrub(`raw ${secret}`)).toBe("raw [redacted]");
  });

  it("never registers short secrets (they would redact ordinary words)", () => {
    const r = new Redactor();
    r.add("admin");
    r.add("1234567");
    expect(r.scrub("admin 1234567")).toBe("admin 1234567");
  });

  it("reference-counts identical secrets of concurrent attempts", () => {
    const r = new Redactor();
    r.add("shared-password-1");
    r.add("shared-password-1");
    r.remove("shared-password-1");
    expect(r.scrub("shared-password-1")).toBe("[redacted]");
    r.remove("shared-password-1");
    expect(r.scrub("shared-password-1")).toBe("shared-password-1");
  });
});
