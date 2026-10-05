import { describe, expect, it } from "vitest";
import { normalizeFullName } from "./name";

describe("normalizeFullName", () => {
  it("trims and collapses inner whitespace", () => {
    expect(normalizeFullName("  Jane \t  van   Doe \n")).toBe("Jane van Doe");
  });

  it("refuses fewer than 2 or more than 100 characters with invalid_name", () => {
    for (const bad of ["", "   ", "J", "x".repeat(101)]) expect(() => normalizeFullName(bad)).toThrow(expect.objectContaining({ code: "invalid_name", message: "Enter your name (2–100 characters)." }));
    expect(normalizeFullName("Jo")).toBe("Jo");
    expect(normalizeFullName("x".repeat(100))).toHaveLength(100);
  });
});
