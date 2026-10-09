import { describe, expect, it } from "vitest";
import { AI_OVERRIDE_CONFIDENCE, type AiPick, aiNotes, applyAiPicks, withAiAnswers } from "./ai-fill";
import { DEMO_RUBRIC } from "./demo";
import { unitsOf } from "./model";
import { type AutoAnswers, seedAnswers, stateOf, summarize } from "./sheet";

const units = unitsOf(DEMO_RUBRIC);
const byRow = (row: string) => units.find((u) => u.row === row)!;
const folder = byRow("The package folder is named ias0220_xxxxxx");
const spacing = byRow("Wheel spacing is 0.35 m");
const diameter = byRow("Wheel diameter is 0.10 m");
const extras = units.find((u) => u.kind === "multi_choice")!;

const auto: AutoAnswers = {
  [folder.key]: { answer: "Yes", confidence: 0.95 },
  [spacing.key]: { answer: "No", confidence: 0.7 },
  [diameter.key]: { answer: "Yes", confidence: 0.3, basis: "needs_human", hint: "Measure in RViz" },
};
const seeded = seedAnswers(DEMO_RUBRIC, auto);
const pick = (key: string, option: string, confidence = 0.9, reason = "robot.urdf:42 says so"): AiPick => ({ key, option, confidence, reason });
const opts = { locked: [] as string[] };

describe("applyAiPicks", () => {
  it("fills an empty row that needs the grader only when the AI is sure enough (S41)", () => {
    const out = applyAiPicks(units, seeded, auto, [pick(diameter.key, "No", AI_OVERRIDE_CONFIDENCE, "")], opts);
    expect(out[diameter.key]).toBe("No");
    expect(seeded[diameter.key]).toBeUndefined();
    expect(applyAiPicks(units, seeded, auto, [pick(diameter.key, "No", 0.69)], opts)).toBe(seeded);
    expect(aiNotes(units, seeded, auto, [pick(diameter.key, "No", 0.69)])[diameter.key]).toMatchObject({ status: "suggests", notUsed: "unsure" });
  });

  it("replaces an untouched checker answer only when confident and explained", () => {
    expect(applyAiPicks(units, seeded, auto, [pick(spacing.key, "Yes", AI_OVERRIDE_CONFIDENCE)], opts)[spacing.key]).toBe("Yes");
    expect(applyAiPicks(units, seeded, auto, [pick(spacing.key, "Yes", 0.69)], opts)[spacing.key]).toBe("No");
    expect(applyAiPicks(units, seeded, auto, [pick(spacing.key, "Yes", 0.95, "  ")], opts)[spacing.key]).toBe("No");
  });

  it("never overwrites the grader's own answer or a locked row", () => {
    const mine = { ...seeded, [spacing.key]: "Partly", [diameter.key]: "Yes" };
    const out = applyAiPicks(units, mine, auto, [pick(spacing.key, "Yes"), pick(diameter.key, "No")], opts);
    expect(out[spacing.key]).toBe("Partly");
    expect(out[diameter.key]).toBe("Yes");
    expect(applyAiPicks(units, seeded, auto, [pick(diameter.key, "No")], { locked: [diameter.key] })[diameter.key]).toBeUndefined();
  });

  it("fills a multi-choice row with a one-item list", () => {
    const option = extras.options[0].label;
    expect(applyAiPicks(units, seeded, auto, [pick(extras.key, option)], opts)[extras.key]).toEqual([option]);
  });

  it("Run again updates rows that still hold the earlier run's answer, and reverts a checker row it no longer changes", () => {
    const first = [pick(spacing.key, "Yes"), pick(diameter.key, "No")];
    const afterFirst = applyAiPicks(units, seeded, auto, first, opts);
    expect(afterFirst).toMatchObject({ [spacing.key]: "Yes", [diameter.key]: "No" });
    const second = [pick(spacing.key, "Yes", 0.5), pick(diameter.key, "Yes")];
    const afterSecond = applyAiPicks(units, afterFirst, auto, second, { ...opts, previous: first });
    expect(afterSecond[spacing.key]).toBe("No");
    expect(afterSecond[diameter.key]).toBe("Yes");
    // a row the grader changed after the first run is theirs
    const graderTouched = { ...afterFirst, [diameter.key]: "Partly" };
    expect(applyAiPicks(units, graderTouched, auto, second, { ...opts, previous: first })[diameter.key]).toBe("Partly");
  });

  it("after a saved draft, a row holding the checker's answer may be the grader's: only empty rows are filled", () => {
    const out = applyAiPicks(units, seeded, auto, [pick(spacing.key, "Yes"), pick(diameter.key, "No")], { ...opts, checkerMayBeGraders: true });
    expect(out[spacing.key]).toBe("No");
    expect(out[diameter.key]).toBe("No");
    // …but a row still holding the earlier run's answer is the AI's
    const first = [pick(diameter.key, "No")];
    const filled = applyAiPicks(units, seeded, auto, first, opts);
    expect(applyAiPicks(units, filled, auto, [pick(diameter.key, "Yes")], { ...opts, previous: first, checkerMayBeGraders: true })[diameter.key]).toBe("Yes");
  });

  it("never touches a row the grader set since the sheet opened (an Undo, Accept all auto)", () => {
    const out = applyAiPicks(units, seeded, auto, [pick(spacing.key, "Yes"), pick(diameter.key, "No")], { ...opts, touched: new Set([spacing.key, diameter.key]) });
    expect(out).toBe(seeded);
  });

  it("Run again clears a needs-you row the new run no longer answers, but not the grader's", () => {
    const first = [pick(diameter.key, "No")];
    const filled = applyAiPicks(units, seeded, auto, first, opts);
    const out = applyAiPicks(units, filled, auto, [], { ...opts, previous: first });
    expect(out[diameter.key]).toBeUndefined();
    expect(applyAiPicks(units, { ...filled, [diameter.key]: "Yes" }, auto, [], { ...opts, previous: first })[diameter.key]).toBe("Yes");
  });

  it("ignores rows that aren't on the sheet", () => {
    expect(applyAiPicks(units, seeded, auto, [pick("gone", "Yes")], opts)).toBe(seeded);
    // nothing to change: the same object, so the sheet doesn't save a draft for nothing
    expect(applyAiPicks(units, seeded, auto, [pick(folder.key, "Yes")], opts)).toBe(seeded);
  });
});

describe("aiNotes", () => {
  it("marks each row against the current answers", () => {
    const picks = [pick(folder.key, "Yes"), pick(spacing.key, "Yes"), pick(diameter.key, "No")];
    const applied = applyAiPicks(units, seeded, auto, picks, opts);
    const notes = aiNotes(units, applied, auto, picks);
    expect(notes[folder.key].status).toBe("agrees");
    expect(notes[spacing.key]).toMatchObject({ status: "changed", checker: "No", option: "Yes" });
    expect(notes[diameter.key]).toMatchObject({ status: "filled", option: "No" });
    expect(notes[diameter.key].checker).toBeUndefined();
  });

  it("drops the agreement marker once the grader moves away from the agreed answer", () => {
    const notes = aiNotes(units, { ...seeded, [folder.key]: "No" }, auto, [pick(folder.key, "Yes")]);
    expect(notes[folder.key]).toBeUndefined();
  });

  it("offers a multi-choice option added to the grader's selection, and nothing when it is already in it", () => {
    const [a, b] = extras.options.map((o) => o.label);
    expect(aiNotes(units, { [extras.key]: [a] }, auto, [pick(extras.key, b)])[extras.key]).toMatchObject({ status: "suggests", value: [a, b] });
    expect(aiNotes(units, { [extras.key]: [a, b] }, auto, [pick(extras.key, b)])[extras.key]).toBeUndefined();
    expect(aiNotes(units, { [extras.key]: [b] }, auto, [pick(extras.key, b)])[extras.key].status).toBe("filled");
  });

  it("says when the AI's answer was not used", () => {
    const picks = [pick(spacing.key, "Yes", 0.5), pick(diameter.key, "No")];
    const notes = aiNotes(units, { ...seeded, [diameter.key]: "Yes" }, auto, picks);
    expect(notes[spacing.key]).toMatchObject({ status: "disagrees", notUsed: "unsure" });
    expect(notes[diameter.key]).toMatchObject({ status: "suggests", notUsed: "yours" });
  });
});

describe("withAiAnswers (S43): the AI's answers on the sheet the way the checker's are", () => {
  it("makes a confident AI answer the auto answer of a row the checker didn't answer, with its reason", () => {
    const option = extras.options[0].label;
    const sheet = withAiAnswers(units, auto, [pick(diameter.key, "No", 0.8, "radius 0.05 in robot.xml"), pick(extras.key, option)], []);
    expect(sheet[diameter.key]).toEqual({ answer: "No", confidence: 0.8, basis: "auto", evidence: "radius 0.05 in robot.xml", source: "ai" });
    expect(sheet[extras.key]).toMatchObject({ answer: [option], source: "ai" });
    expect(sheet[folder.key]).toBe(auto[folder.key]);
    expect(auto[diameter.key].source).toBeUndefined();
  });

  it("leaves the checker's answers, unsure answers, locked rows and unknown options alone", () => {
    expect(withAiAnswers(units, auto, [pick(spacing.key, "Yes"), pick(diameter.key, "No", 0.69), pick(extras.key, "Not an option")], [])).toBe(auto);
    expect(withAiAnswers(units, auto, [pick(diameter.key, "No")], [diameter.key])).toBe(auto);
    expect(withAiAnswers(units, auto, [], [])).toBe(auto);
  });

  it("counts AI rows under Auto — verify, and a row the grader changes stays there as edited", () => {
    const sheet = withAiAnswers(units, auto, [pick(diameter.key, "No")], []);
    const filled = applyAiPicks(units, seeded, auto, [pick(diameter.key, "No")], opts);
    expect(summarize(units, filled, sheet).counts.auto).toBe(summarize(units, seeded, auto).counts.auto + 1);
    expect(stateOf(diameter, filled, sheet)).toBe("auto");
    expect(stateOf(diameter, { ...filled, [diameter.key]: "Yes" }, sheet)).toBe("edited");
  });
});
