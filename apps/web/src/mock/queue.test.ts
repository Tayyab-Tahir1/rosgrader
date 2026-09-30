import { describe, expect, it } from "vitest";
import { QUEUE } from "./queue";

describe("queue mock", () => {
  it("shows auto-check results only for students a grader has opened (PLAN §3 autonomy trigger)", () => {
    for (const row of QUEUE) {
      if (row.state === "to-do") expect(row.checks, row.name).toBeNull();
      else expect(row.checks, row.name).not.toBeNull();
    }
  });
});
