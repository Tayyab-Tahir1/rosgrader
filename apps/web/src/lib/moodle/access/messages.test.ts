import { describe, expect, it } from "vitest";
import { CONNECT_ERRORS, connectErrorMessage } from "./messages";

describe("connectErrorMessage (Admin → Moodle connection)", () => {
  it("names the admin's own TalTech username for a username mismatch, never 'Use Sign in with Microsoft'", () => {
    const message = connectErrorMessage("identity_mismatch", { username: "first.last@example.test" });
    expect(message).toBe("This Moodle account isn't yours: its username must be your TalTech username (first.last@example.test).");
    expect(message).not.toMatch(/Sign in with Microsoft/);
  });

  it("keeps the shared copy for every other reason", () => {
    expect(connectErrorMessage("not_same_person", { username: "x@example.test" })).toBe(CONNECT_ERRORS.not_same_person);
    expect(connectErrorMessage("moodle_account_taken", { username: "x@example.test" })).toBe(CONNECT_ERRORS.moodle_account_taken);
  });
});
