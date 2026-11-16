import { describe, expect, it } from "vitest";
import { sheetTotals } from "@/lib/grades/score";
import { bonusSheet } from "./bonus-fixture";
import { DEMO_RUBRIC } from "./demo";
import { type Rubric, unitsOf } from "./model";
import { bonusKeys, isBonusText, scoreParts } from "./scoring";

const sheet = bonusSheet();
/** The demo sheet without its "Bonus: extra features present" question. */
const plain: Rubric = { ...DEMO_RUBRIC, sections: DEMO_RUBRIC.sections.map((sec) => ({ ...sec, items: sec.items.filter((i) => !isBonusText(i.title)) })) };
const units = unitsOf(sheet);
const key = (title: string) => units.find((u) => u.title === title || u.row === title)!.key;
const answers = (node: "Yes" | "No", plot: "Yes" | "No", bonus?: "Yes" | "No") => ({
  [key("The node starts")]: node,
  [key("The plot is correct")]: plot,
  ...(bonus ? { [key("[Bonus] The image shows the full trajectory")]: bonus } : {}),
});

describe("S53: bonus parts of a sheet", () => {
  it("isBonusText matches the marker as a word, in any case", () => {
    expect(["[Bonus] The image…", "Bonus task 1: steering", "Criterion 6. Bonus task: the node", "BONUS"].every(isBonusText)).toBe(true);
    expect(["Bonuses", "Bonusless", "Grading", "", null, undefined].some(isBonusText)).toBe(false);
  });

  it("bonusKeys takes questions, grid rows and whole grids or sections titled as bonus", () => {
    expect([...bonusKeys(sheet)]).toEqual([key("[Bonus] The image shows the full trajectory")]);
    const grid: Rubric = structuredClone(sheet);
    grid.sections[0].title = "Bonus section";
    expect(bonusKeys(grid).size).toBe(units.length);
    expect(bonusKeys(DEMO_RUBRIC).size).toBe(1);
    expect(bonusKeys(plain).size).toBe(0);
  });

  it("scoreParts splits the sum into the compulsory part and the bonus part, each with its own best total", () => {
    expect(scoreParts(sheet, answers("Yes", "No", "Yes"))).toEqual({ compulsory: { points: 60, max: 100 }, bonus: { points: 10, max: 10 } });
    expect(scoreParts(sheet, answers("Yes", "Yes"))).toEqual({ compulsory: { points: 100, max: 100 }, bonus: { points: 0, max: 10 } });
    expect(scoreParts(plain, {})).toBeNull();
  });

  it("sheetTotals caps the total at the task's maximum: 85 + 5 = 90, 100 + 10 = 100", () => {
    expect(sheetTotals(sheet, answers("Yes", "No", "Yes"))).toMatchObject({ points: 70, max: 100, raw: 70, capped: false });
    expect(sheetTotals(sheet, answers("Yes", "Yes", "Yes"))).toMatchObject({ points: 100, max: 100, raw: 110, capped: true });
    expect(sheetTotals(sheet, answers("Yes", "Yes", "Yes"), 50)).toMatchObject({ points: 50, max: 50, capped: true });
  });
});

describe("S53: the comment to the student is found when the import missed its role", () => {
  it("the only unmarked long text titled 'comment' (not for the teachers) is the comment to the student", () => {
    expect(units.filter((u) => u.role).map((u) => [u.title, u.role])).toEqual([
      ["Comments: reasons for losing points or else", "student_comment"],
      ["Comments to the teachers, if any", "teacher_comment"],
    ]);
  });

  it("an explicit role wins; two candidates leave the sheet as it is", () => {
    expect(unitsOf(DEMO_RUBRIC).filter((u) => u.role === "student_comment")).toHaveLength(1);
    const two: Rubric = structuredClone(sheet);
    two.sections[0].items.push({ id: "i-more", type: "long_text", title: "More comments", key: "More comments", keyNorm: "More comments", required: false });
    expect(unitsOf(two).some((u) => u.role === "student_comment")).toBe(false);
  });
});
