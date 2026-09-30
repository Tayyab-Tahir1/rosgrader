import { describe, expect, it } from "vitest";
import { DEMO_RUBRIC } from "./demo";
import { unitsOf } from "./model";
import {
  answerForDigit,
  type AutoAnswers,
  defaultFilter,
  inFilter,
  nextNeedingInput,
  seedAnswers,
  stateOf,
  summarize,
  usableAuto,
} from "./sheet";

const units = unitsOf(DEMO_RUBRIC);
const byRow = (row: string) => units.find((u) => u.row === row)!;
const folder = byRow("The package folder is named ias0220_xxxxxx");
const spacing = byRow("Wheel spacing is 0.35 m");
const diameter = byRow("Wheel diameter is 0.10 m");
const extras = units.find((u) => u.kind === "multi_choice")!;

const auto: AutoAnswers = {
  [folder.key]: { answer: "Yes", confidence: 0.95, evidence: "folder ias0220_123456/" },
  [spacing.key]: { answer: "No", confidence: 0.7, evidence: "spacing 0.30 m" },
  [diameter.key]: { answer: "Yes", confidence: 0.3, basis: "needs_human", hint: "Measure in RViz" },
};

describe("sheet state", () => {
  it("never pre-selects low-confidence needs-human guesses", () => {
    expect(usableAuto(auto[folder.key])).toBe(true);
    expect(usableAuto(auto[diameter.key])).toBe(false);
    expect(usableAuto({ answer: "Yes", basis: "needs_human", confidence: 0.6 })).toBe(true);
    const seeded = seedAnswers(DEMO_RUBRIC, auto);
    expect(seeded).toEqual({ [folder.key]: "Yes", [spacing.key]: "No" });
    expect(seedAnswers(DEMO_RUBRIC, auto, { [folder.key]: "No" })[folder.key]).toBe("No");
  });

  it("marks a changed auto answer as edited, and undo restores auto", () => {
    const answers = seedAnswers(DEMO_RUBRIC, auto);
    expect(stateOf(spacing, answers, auto)).toBe("auto");
    const edited = { ...answers, [spacing.key]: "Yes" };
    expect(stateOf(spacing, edited, auto)).toBe("edited");
    expect(stateOf(spacing, { ...edited, [spacing.key]: auto[spacing.key].answer! }, auto)).toBe("auto");
    expect(stateOf(diameter, edited, auto)).toBe("needs");
  });

  it("counts filter tabs and progress", () => {
    const answers = { ...seedAnswers(DEMO_RUBRIC, auto), [spacing.key]: "Yes", [diameter.key]: "Yes" };
    const s = summarize(units, answers, auto);
    expect(s.total).toBe(12);
    expect(s.answered).toBe(3);
    expect(s.counts).toEqual({ needs: 12 - 3, auto: 2, edited: 1, all: 12 });
    expect(s.requiredLeft).toBe(units.filter((u) => u.required).length - 3);
    expect({ autoKept: s.autoKept, edited: s.edited, manual: s.manual }).toEqual({ autoKept: 1, edited: 1, manual: 1 });
    expect(defaultFilter(s)).toBe("needs");
  });

  it("keeps rows in their origin tab when answered, and lists edits live", () => {
    const answers = { [spacing.key]: "Yes", [diameter.key]: "Yes" };
    expect(inFilter("needs", diameter, answers, auto)).toBe(true);
    expect(inFilter("auto", spacing, answers, auto)).toBe(true);
    expect(inFilter("edited", spacing, answers, auto)).toBe(true);
    expect(inFilter("edited", folder, answers, auto)).toBe(true);
    expect(inFilter("edited", folder, { [folder.key]: "Yes" }, auto)).toBe(false);
    expect(inFilter("all", extras, answers, auto)).toBe(true);
  });

  it("n/p walk the unanswered units, wrapping around", () => {
    const answers = seedAnswers(DEMO_RUBRIC, auto);
    const first = nextNeedingInput(units, answers, null, 1);
    expect(first).toBe(units[0].key);
    expect(nextNeedingInput(units, answers, units[1].key, 1)).toBe(units[3].key); // skips the answered folder row
    // Optional rows (the bonus multi-choice, the teacher comment) are skipped.
    expect(nextNeedingInput(units, answers, units[0].key, -1)).toBe(units[units.length - 2].key);
    const joints = units.findIndex((u) => u.kind === "single_choice");
    expect(nextNeedingInput(units, answers, units[joints].key, 1)).toBe(units[joints + 2].key);
    const all = Object.fromEntries(units.map((u) => [u.key, u.options[0]?.label ?? "x"]));
    expect(nextNeedingInput(units, all, null, 1)).toBeNull();
  });

  it("digits pick options, toggling on multi-choice", () => {
    expect(answerForDigit(folder, undefined, 3)).toBe("No");
    expect(answerForDigit(folder, undefined, 4)).toBeNull();
    expect(answerForDigit(extras, ["Caster wheel"], 2)).toEqual(["Caster wheel", "Lidar link"]);
    expect(answerForDigit(extras, ["Caster wheel"], 1)).toEqual([]);
  });
});
