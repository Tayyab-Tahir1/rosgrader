import { describe, expect, it } from "vitest";
import { PASSWORD_MAX, PASSWORD_MIN, passwordProblem } from "./policy";

const who = { email: "Jane.Doe@example.test", fullName: "Jane Doe Example" };

describe("passwordProblem", () => {
  it("accepts 12–128 characters that avoid the email name and the full name", () => {
    expect(PASSWORD_MIN).toBe(12);
    expect(PASSWORD_MAX).toBe(128);
    expect(passwordProblem("a".repeat(11) + "Z", who)).toBeNull();
    expect(passwordProblem("x".repeat(128), who)).toBeNull();
    expect(passwordProblem("correct horse battery", { email: "ab@example.test" })).toBeNull();
  });

  it("gives each failure its own message", () => {
    const short = passwordProblem("short pass1", who);
    const long = passwordProblem("x".repeat(129), who);
    const local = passwordProblem("my jane.doe secret", who);
    const name = passwordProblem("  jane doe EXAMPLE ", who);
    expect(short).toMatch(/at least 12/);
    expect(long).toMatch(/at most 128/);
    expect(local).toMatch(/email/);
    expect(name).toMatch(/name/);
    expect(new Set([short, long, local, name]).size).toBe(4);
    expect(passwordProblem("JANE.DOE", { email: "jane.doe@example.test" })).toMatch(/at least 12/);
    expect(passwordProblem("jane.doe1234567", { email: "jane.doe@example.test" })).toMatch(/email/);
  });
});
