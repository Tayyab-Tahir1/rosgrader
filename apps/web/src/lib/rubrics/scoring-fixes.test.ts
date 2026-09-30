import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseForm } from "@/lib/google/form-parser";
import { scoreFromWeights, type WeightMap } from "@/lib/google/weights";
import { DEMO_RUBRIC } from "./demo";
import { optionPoints, rubricFromGoogleForm } from "./import-google";
import { type Rubric, normKey, unitsOf, withDerivedKeys } from "./model";
import { roundPoints } from "./points";
import { scoreRubric, validateAnswers } from "./scoring";
import { seedAnswers, stateOf, summarize } from "./sheet";

const units = unitsOf(DEMO_RUBRIC);
const extras = units.find((u) => u.kind === "multi_choice")!;
const joints = units.find((u) => u.kind === "single_choice")!;
const comment = units.find((u) => u.role === "student_comment")!;

describe("fix 1 — answer shapes", () => {
  it("rejects duplicate options in a multi-choice answer and scores each option once", () => {
    const dup = { [extras.key]: ["Caster wheel", "Caster wheel", "Caster wheel"] };
    expect(validateAnswers(DEMO_RUBRIC, dup).invalid).toEqual([{ key: extras.key, reason: "duplicate_option" }]);
    expect(scoreRubric(DEMO_RUBRIC, dup).points).toBe(1);
  });

  it("rejects answers for keys that are not in the rubric", () => {
    expect(validateAnswers(DEMO_RUBRIC, { "Not a question": "Yes" }).invalid).toContainEqual({ key: "Not a question", reason: "unknown_key" });
  });

  it.each([
    ["a number", 3],
    ["null", null],
    ["an object", { label: "Yes" }],
    ["an array with a number", ["Caster wheel", 1]],
    ["an array for a text field", ["hello"]],
  ])("rejects %s as an answer shape", (_name, value) => {
    const key = _name === "an array for a text field" ? comment.key : _name === "an array with a number" ? extras.key : joints.key;
    const v = validateAnswers(DEMO_RUBRIC, { [key]: value } as Record<string, unknown>);
    expect(v.ok).toBe(false);
    expect(v.invalid.map((i) => i.key)).toContain(key);
  });

  it("never throws or scores on hostile shapes", () => {
    expect(() => scoreRubric(DEMO_RUBRIC, { [joints.key]: 7 } as unknown as Record<string, string>)).not.toThrow();
    expect(scoreRubric(DEMO_RUBRIC, { [joints.key]: { x: 1 } } as unknown as Record<string, string>).points).toBe(0);
  });
});

describe("fix 3 — blank rows and rounding", () => {
  it("rounds totals to 2 decimals, half away from zero, without float noise", () => {
    expect(roundPoints(1.005)).toBe(1.01);
    expect(roundPoints(-1.005)).toBe(-1.01);
    expect(roundPoints(0.1 + 0.2)).toBe(0.3);
    expect(roundPoints(2 / 3)).toBe(0.67);
    expect(Object.is(roundPoints(-0.001), 0)).toBe(true);
  });

  it("stores unrounded option points", () => {
    expect(optionPoints(-1, "b", ["a", "b", "c", "d"])).toBeCloseTo(-1 / 3, 12);
    expect(optionPoints(-1, "b", ["a", "b", "c", "d"])).not.toBe(-0.333);
  });

  it("a blank row scores 0 in S2's scoreFromWeights too (no penalty, no credit)", () => {
    const form = parseForm(JSON.parse(readFileSync(path.resolve(process.cwd(), "../../fixtures/forms/task-2.json"), "utf8")).fbPublicLoadData);
    const unit = form.units.find((u) => u.options.length === 2)!;
    const weights: WeightMap = new Map([[normKey(unit.rowKey), -3]]);
    expect(scoreFromWeights(weights, { [unit.rowKey]: "" }, form).points).toBe(0);
    expect(scoreFromWeights(weights, { [unit.rowKey]: "  " }, form).points).toBe(0);
    expect(scoreFromWeights(weights, { [unit.rowKey]: unit.options[1] }, form).points).toBe(-3);
  });

  it("native and Numeric-tab scores agree on every form fixture for random weights and answers (incl. blanks)", () => {
    let seed = 42;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const weightChoices = [-5, -3, -2.5, -1, -1 / 3, 0.5, 1, 2, 3, 4, 7 / 3];
    for (const name of ["task-1", "task-2", "task-3.1", "task-3.2"]) {
      const form = parseForm(JSON.parse(readFileSync(path.resolve(process.cwd(), `../../fixtures/forms/${name}.json`), "utf8")).fbPublicLoadData);
      for (let round = 0; round < 40; round++) {
        const weights: WeightMap = new Map();
        for (const u of form.units) if (u.options.length > 0 && rand() < 0.8) weights.set(normKey(u.rowKey), weightChoices[Math.floor(rand() * weightChoices.length)]);
        const { rubric } = rubricFromGoogleForm(form, { weights });
        const answers: Record<string, string> = {};
        for (const u of form.units) {
          if (u.options.length === 0) continue;
          const r = rand();
          if (r < 0.15) answers[u.rowKey] = "";
          else if (r < 0.25) continue;
          else answers[u.rowKey] = u.options[Math.floor(rand() * u.options.length)];
        }
        expect(scoreRubric(rubric, answers).points, `${name} round ${round}`).toBe(scoreFromWeights(weights, answers, form).points);
      }
    }
  });
});

describe("fix 4 — prototype-named questions", () => {
  const r: Rubric = withDerivedKeys({
    ...DEMO_RUBRIC,
    sections: [
      {
        id: "s",
        title: "S",
        items: [
          { id: "a", type: "short_text", title: "constructor", key: "", keyNorm: "", required: true },
          { id: "b", type: "single_choice", title: "toString", key: "", keyNorm: "", required: true, options: [{ id: "o", label: "Yes", points: 2 }] },
          { id: "c", type: "long_text", title: "__proto__", key: "", keyNorm: "", required: true },
        ],
      },
    ],
  });
  const us = unitsOf(r);

  it("treats inherited Object properties as unanswered", () => {
    const v = validateAnswers(r, {});
    expect(v.missing.map((m) => m.key)).toEqual(["constructor", "toString", "__proto__"]);
    expect(v.invalid).toEqual([]);
    expect(scoreRubric(r, {}).points).toBe(0);
    expect(summarize(us, {}, {}).answered).toBe(0);
    expect(seedAnswers(r, {})).toEqual({});
    expect(stateOf(us[1], {}, {})).toBe("needs");
  });

  it("scores and validates real answers for those keys", () => {
    const answers = JSON.parse('{"constructor":"900001","toString":"Yes","__proto__":"fine"}') as Record<string, string>;
    expect(validateAnswers(r, answers)).toEqual({ ok: true, missing: [], invalid: [] });
    expect(scoreRubric(r, answers).points).toBe(2);
    expect(summarize(us, answers, {}).answered).toBe(3);
  });
});
