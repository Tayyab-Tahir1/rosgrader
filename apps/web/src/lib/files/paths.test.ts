import path from "node:path";
import { describe, expect, it } from "vitest";
import { isInside, safeSegment, submissionDir, uniqueSafeNames } from "./paths";

describe("safeSegment", () => {
  it("neutralises traversal and separators", () => {
    expect(safeSegment("../../etc/passwd")).toBe("_.._etc_passwd");
    expect(safeSegment("..\\..\\win.ini")).toBe("_.._win.ini");
    expect(safeSegment("...hidden")).toBe("hidden");
    expect(safeSegment("")).toBe("file");
    expect(safeSegment("a\u0000b\nc.zip")).toBe("abc.zip");
  });
  it("never starts with a dot, whatever whitespace comes first (the app's .rosgrader dir stays unnameable)", () => {
    expect(safeSegment("\u00a0.rosgrader")).toBe("rosgrader");
    expect(safeSegment("\ufeff..")).toBe("file");
    expect(safeSegment(" .")).toBe("file");
    expect(safeSegment(". .x")).toBe("x");
    expect(safeSegment(" \u00a0\ufeff .rosgrader.zip")).toBe("rosgrader.zip");
    // the 200-character tail of a 201-character name starts with a dot
    const tail = safeSegment(`a${".".repeat(1)}${"b".repeat(199)}`);
    expect(tail.startsWith(".")).toBe(false);
    expect(tail).toBe("b".repeat(199));
  });
  it("keeps normal names and bounds the length", () => {
    expect(safeSegment("ias0220_900001.zip")).toBe("ias0220_900001.zip");
    expect(safeSegment("x".repeat(500)).length).toBe(200);
  });
});

describe("submissionDir / uniqueSafeNames / isInside", () => {
  it("builds the cache layout", () => {
    expect(submissionDir("/d", 7, 1001, "abc123")).toBe(path.join("/d", "submissions", "7", "1001", "abc123"));
    expect(isInside(submissionDir("/d", 7, 1001, "../../x"), "/d")).toBe(false);
  });
  it("de-duplicates colliding names case-insensitively", () => {
    expect(uniqueSafeNames(["a.zip", "A.zip", "a.zip", "b.zip"])).toEqual(["a.zip", "A-2.zip", "a-3.zip", "b.zip"]);
  });
  it("detects escapes", () => {
    expect(isInside("/d/x", "/d/x/y")).toBe(true);
    expect(isInside("/d/x", "/d/y")).toBe(false);
    expect(isInside("/d/x", "/d/x")).toBe(false);
  });
});
