import { describe, expect, it } from "vitest";
import { safeNext } from "./redirect";

describe("safeNext", () => {
  it("keeps same-site relative paths", () => {
    expect(safeNext("/admin/users?tab=invites")).toBe("/admin/users?tab=invites");
  });

  it("drops absolute, protocol-relative and non-string targets", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "admin", "", null, 3]) {
      expect(safeNext(bad)).toBeNull();
    }
  });
});
