import { describe, expect, it } from "vitest";
import { localPartUsernames, moodleBindAllowed } from "./moodle-binding";

const MS_USER = { msOid: "00000001-aaaa-4bbb-8ccc-dddddddddddd", moodleUserId: null, username: "first.last@example.test" };

describe("moodleBindAllowed", () => {
  it("binds a Microsoft-created user only to the Moodle username equal to the full UPN (case-insensitive) by default", () => {
    expect(moodleBindAllowed(MS_USER, "First.Last@example.test", false)).toBe(true);
    expect(moodleBindAllowed(MS_USER, "first.last", false)).toBe(false);
    expect(moodleBindAllowed(MS_USER, "attacker", false)).toBe(false);
    expect(moodleBindAllowed(MS_USER, "first.last@other.example", false)).toBe(false);
    expect(moodleBindAllowed(MS_USER, "", false)).toBe(false);
  });

  it("accepts the local part only when the Moodle site's usernames have no domain (opt-in)", () => {
    expect(moodleBindAllowed(MS_USER, "first.last", true)).toBe(true);
    expect(moodleBindAllowed(MS_USER, "first", true)).toBe(false);
    expect(localPartUsernames({})).toBe(false);
    expect(localPartUsernames({ ROSGRADER_MOODLE_USERNAME_LOCALPART: "1" })).toBe(true);
    expect(localPartUsernames({ ROSGRADER_MOODLE_USERNAME_LOCALPART: "true" })).toBe(false);
  });

  it("does not apply to users without Microsoft sign-in or already bound to a Moodle account", () => {
    expect(moodleBindAllowed({ ...MS_USER, msOid: null }, "anyone", false)).toBe(true);
    expect(moodleBindAllowed({ ...MS_USER, moodleUserId: 5001 }, "anyone", false)).toBe(true);
  });
});
