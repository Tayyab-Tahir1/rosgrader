import { describe, expect, it } from "vitest";
import type { Unit } from "@/lib/rubrics/model";
import type { AutoAnswers } from "@/lib/rubrics/sheet";
import { MAX_REQUESTS, ROWS_PER_REQUEST, rowsToAsk } from "./ask-rows";

const unit = (key: string, extra: Partial<Unit> = {}): Unit => ({
  key,
  keyNorm: key,
  kind: "grid_row",
  required: true,
  title: "T",
  row: key,
  sectionId: "s",
  itemId: "i",
  options: [
    { label: "Yes", points: 1 },
    { label: "No", points: 0 },
  ],
  ...extra,
});

describe("S40: the rows an AI run asks about", () => {
  it("needs-you rows first, then the checker's single answers least confident first; never code, text or multi-choice checker rows", () => {
    const units = [
      unit("sure"),
      unit("needs"),
      unit("unsure"),
      unit("code", { role: "student_code" }),
      unit("text", { kind: "long_text", options: [] }),
      unit("multi", { kind: "multi_choice" }),
      unit("odd"),
    ];
    const auto: AutoAnswers = { sure: { answer: "Yes", confidence: 0.95 }, unsure: { answer: "No", confidence: 0.6 }, multi: { answer: ["Yes"], confidence: 0.9 }, odd: { answer: "Maybe", confidence: 0.9 } };
    const { rows, leftOut } = rowsToAsk(units, auto);
    expect(rows.map((r) => r.unit.key)).toEqual(["needs", "unsure", "sure"]);
    expect(rows[1].checker).toEqual({ option: "No", confidence: 0.6 });
    expect(leftOut).toBe(0);
  });

  it("stops at the cap, leaving out the checker's most confident answers", () => {
    const cap = ROWS_PER_REQUEST * MAX_REQUESTS;
    const units = Array.from({ length: cap + 5 }, (_, i) => unit(`r${i}`));
    const auto: AutoAnswers = Object.fromEntries(units.slice(2).map((u, i) => [u.key, { answer: "Yes", confidence: i / 100 }]));
    const { rows, leftOut } = rowsToAsk(units, auto);
    expect(rows).toHaveLength(cap);
    expect(leftOut).toBe(5);
    expect(rows.slice(0, 2).map((r) => r.unit.key)).toEqual(["r0", "r1"]);
    expect(rows.map((r) => r.unit.key)).not.toContain(`r${cap + 4}`);
  });
});
