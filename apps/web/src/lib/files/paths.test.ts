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

describe("safeSegment: controls, bidi and idempotence", () => {
  it("strips controls before normalising, so a control between a letter and its accent cannot survive a second pass", () => {
    const once = safeSegment("e\u0000́.py");
    expect(once).toBe("é.py");
    expect(safeSegment(once)).toBe(once);
  });
  it("strips C1 controls and bidi overrides / isolates (a name cannot display reversed)", () => {
    expect(safeSegment("a\u0085b\u009fc.zip")).toBe("abc.zip");
    expect(safeSegment("report‮gpj.exe")).toBe("reportgpj.exe");
    expect(safeSegment("‪‫‬‭⁦⁧⁨⁩x‎‏؜.py")).toBe("x.py");
    expect(safeSegment("⁦.rosgrader")).toBe("rosgrader");
  });

  it("bounding never starts inside a surrogate pair (the half emoji is dropped, not kept or replaced)", () => {
    // 202 code units: the last 200 start with the low half of the first emoji
    const name = `a${"😀".repeat(100)}b`;
    expect(name.slice(-200).charCodeAt(0)).toBeGreaterThanOrEqual(0xdc00);
    expect(safeSegment(name)).toBe(`${"😀".repeat(99)}b`);
  });

  it("fuzz: f(f(x)) === f(x), never a leading dot, never a separator, control or bidi character", () => {
    // deterministic PRNG (mulberry32): the same 5000 names on every run
    let seed = 0x5eed2023;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pieces = [
      "a", "Z", "é", "e", "́", "̈", "ᄀ", "ᅡ", "Å", "Å", ";", ".", "..", " ", "\t", "\n", "\u0000", "\u001f", "\u007f",
      "\u0080", "\u0085", "\u009f", " ", "﻿", " ", "　", "‪", "‮", "⁦", "⁩", "‎", "/", "\\", ":", "*",
      "?", '"', "<", ">", "|", "_", "-", "😀", "\ud83d", "\ude00", "ä", "日本", ".zip", ".rar", "x".repeat(150),
    ];
    const bad = /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩‎‏؜]/;
    for (let i = 0; i < 5000; i++) {
      const n = 1 + Math.floor(rand() * 12);
      const name = Array.from({ length: n }, () => pieces[Math.floor(rand() * pieces.length)]).join("");
      const once = safeSegment(name);
      expect(safeSegment(once), JSON.stringify(name)).toBe(once);
      expect(once.startsWith("."), JSON.stringify(name)).toBe(false);
      expect(bad.test(once), JSON.stringify(name)).toBe(false);
      expect(once.length).toBeGreaterThan(0);
      expect(once.length).toBeLessThanOrEqual(200);
      expect(once.isWellFormed(), JSON.stringify(name)).toBe(true);
    }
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
