import { describe, expect, it } from "vitest";
import { moodleBindAllowed } from "./moodle-binding";

const MS_USER = { msOid: "00000001-aaaa-4bbb-8ccc-dddddddddddd", moodleUserId: null, username: "first.last@example.test" };

describe("moodleBindAllowed", () => {
  it("binds a Microsoft-created user only to the Moodle username equal to the UPN or its local part", () => {
    expect(moodleBindAllowed(MS_USER, "First.Last@example.test")).toBe(true);
    expect(moodleBindAllowed(MS_USER, "first.last")).toBe(true);
    expect(moodleBindAllowed(MS_USER, "attacker")).toBe(false);
    expect(moodleBindAllowed(MS_USER, "first.last@other.example")).toBe(false);
    expect(moodleBindAllowed(MS_USER, "")).toBe(false);
  });

  it("does not apply to users without Microsoft sign-in or already bound to a Moodle account", () => {
    expect(moodleBindAllowed({ ...MS_USER, msOid: null }, "anyone")).toBe(true);
    expect(moodleBindAllowed({ ...MS_USER, moodleUserId: 5001 }, "anyone")).toBe(true);
  });
});
