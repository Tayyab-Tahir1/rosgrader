import { describe, expect, it } from "vitest";
import { highlightPython, type Token } from "./highlight";

const kinds = (tokens: Token[]) => tokens.filter((t) => t.kind !== "plain").map((t) => [t.kind, t.text]);

describe("highlightPython", () => {
  it("splits source into one token list per line", () => {
    expect(highlightPython("a = 1\nb = 2\n")).toHaveLength(3);
  });

  it("marks keywords, function names, numbers, strings and comments", () => {
    const [line] = highlightPython('def tick(self): return 0.5  # 2 Hz "not a string"');
    expect(kinds(line)).toEqual([
      ["keyword", "def"],
      ["fn", "tick"],
      ["keyword", "return"],
      ["number", "0.5"],
      ["comment", '# 2 Hz "not a string"'],
    ]);
  });

  it("handles quotes inside strings and escaped quotes", () => {
    const [line] = highlightPython(`msg = 'it\\'s' + "a # b"`);
    expect(kinds(line)).toEqual([
      ["string", `'it\\'s'`],
      ["string", '"a # b"'],
    ]);
  });

  it("does not highlight keywords inside identifiers", () => {
    const [line] = highlightPython("import_name = in_topic");
    expect(kinds(line)).toEqual([]);
  });

  it("preserves the exact source text", () => {
    const src = "from rclpy.node import Node\n\nclass Walker(Node):\n    pass";
    const joined = highlightPython(src).map((l) => l.map((t) => t.text).join("")).join("\n");
    expect(joined).toBe(src);
  });
});
