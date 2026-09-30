import { describe, expect, it } from "vitest";
import { safeNext } from "./redirect";

describe("safeNext", () => {
  it("keeps same-site relative paths", () => {
    expect(safeNext("/admin/users?tab=invites")).toBe("/admin/users?tab=invites");
  });

  it("drops targets the URL parser would turn into another origin", () => {
    for (const bad of ["/\t/evil.example", "/\n/evil.example", "/\r\n/evil.example", "/%09/evil.example".replace("%09", "\t")]) {
      expect(safeNext(bad)).toBeNull();
    }
  });

  it("drops absolute, protocol-relative and non-string targets", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "admin", "", null, 3]) {
      expect(safeNext(bad)).toBeNull();
    }
  });
});
