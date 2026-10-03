import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adoptLegacyNames, legacySafeSegment, markNamesCurrent } from "./legacy-names";
import { safeSegment, uniqueSafeNames } from "./paths";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "rg-legacy-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (name: string, body: string) => writeFileSync(path.join(dir, name), body);
const read = (name: string) => readFileSync(path.join(dir, name), "utf8");
const own = () => readdirSync(dir).filter((n) => !n.startsWith("."));

describe("legacySafeSegment", () => {
  it("is the pre-S23 rule: C1 / bidi characters kept, controls stripped after NFC", () => {
    expect(legacySafeSegment("report‏.py")).toBe("report‏.py");
    expect(legacySafeSegment("a\u0085b.zip")).toBe("a\u0085b.zip");
    expect(legacySafeSegment("e\u0000́.py")).toBe("é.py");
    expect(legacySafeSegment("...x/y")).toBe("x_y");
    expect(safeSegment("report‏.py")).toBe("report.py");
  });
});

describe("adoptLegacyNames: files cached under the pre-S23 names", () => {
  it("moves a file to its new name when the old one holds the declared size", async () => {
    put("report‏.py", "abc");
    await adoptLegacyNames(dir, [{ name: "report‏.py", size: 3 }]);
    expect(own()).toEqual(["report.py"]);
    expect(read("report.py")).toBe("abc");
  });

  it("when the de-dup shifts (an old name is now another file's new name), every file keeps its own bytes", async () => {
    // before: "a‎.py" → "a‎.py", "a.py" → "a.py"; now: "a.py" for the first, "a-2.py" for the second
    const files = [{ name: "a‎.py", size: 3 }, { name: "a.py", size: 3 }];
    expect(uniqueSafeNames(files.map((f) => f.name))).toEqual(["a.py", "a-2.py"]);
    put("a‎.py", "one");
    put("a.py", "two");
    await adoptLegacyNames(dir, files);
    expect(own().sort()).toEqual(["a-2.py", "a.py"]);
    expect(read("a.py")).toBe("one");
    expect(read("a-2.py")).toBe("two");
    // a second pass (the next open) must not take "a.py" — now the first file's — for the second file's old name
    await adoptLegacyNames(dir, files);
    expect(read("a.py")).toBe("one");
    expect(read("a-2.py")).toBe("two");
  });

  it("a dir downloaded with the current names (marked) is never re-read as old names", async () => {
    const files = [{ name: "a‎.py", size: 3 }, { name: "a.py", size: 3 }];
    await markNamesCurrent(dir, files);
    put("a.py", "one");
    put("a-2.py", "two");
    await adoptLegacyNames(dir, files);
    expect(read("a.py")).toBe("one");
    expect(read("a-2.py")).toBe("two");
  });

  it("a file whose size does not match is left alone (downloaded again), never served under the new name", async () => {
    put("report‏.py", "abcdef");
    await adoptLegacyNames(dir, [{ name: "report‏.py", size: 3 }]);
    expect(existsSync(path.join(dir, "report.py"))).toBe(false);
  });

  it("a file already under its new name wins over a stale old one", async () => {
    put("report‏.py", "old");
    put("report.py", "new");
    await adoptLegacyNames(dir, [{ name: "report‏.py", size: 3 }]);
    expect(own()).toEqual(["report.py"]);
    expect(read("report.py")).toBe("new");
  });

  it("does nothing (and writes nothing) when the names did not change, or the dir does not exist yet", async () => {
    put("main.py", "x");
    await adoptLegacyNames(dir, [{ name: "main.py", size: 1 }]);
    expect(readdirSync(dir)).toEqual(["main.py"]);
    const fresh = path.join(dir, "not-yet");
    await adoptLegacyNames(fresh, [{ name: "report‏.py", size: 3 }]);
    expect(existsSync(fresh)).toBe(false);
  });

  it("leaves the app's own .rosgrader dir in place", async () => {
    mkdirSync(path.join(dir, ".rosgrader"));
    put("report‏.py", "abc");
    await adoptLegacyNames(dir, [{ name: "report‏.py", size: 3 }]);
    expect(existsSync(path.join(dir, ".rosgrader"))).toBe(true);
    expect(read("report.py")).toBe("abc");
  });
});
