import { describe, expect, it } from "vitest";
import { MAX_DIFF_LINES, sideBySide } from "./diff";

describe("side-by-side diff", () => {
  it("pairs matching lines (whitespace-insensitive) and leaves gaps for the rest", () => {
    const { rows, sameLines } = sideBySide("import rclpy\nx = 1\n    pub()\n", "import rclpy\ny = 2\n  pub()\n");
    expect(rows.map((r) => [r.left?.text ?? null, r.right?.text ?? null, r.same])).toEqual([
      ["import rclpy", "import rclpy", true],
      [null, "y = 2", false],
      ["x = 1", null, false],
      ["    pub()", "  pub()", true],
      ["", "", false],
    ]);
    expect(sameLines).toBe(2);
  });

  it("caps very long files", () => {
    const long = Array.from({ length: MAX_DIFF_LINES + 10 }, (_, i) => `l${i}`).join("\n");
    const r = sideBySide(long, long);
    expect(r.truncated).toBe(true);
    expect(r.rows).toHaveLength(MAX_DIFF_LINES);
  });
});
