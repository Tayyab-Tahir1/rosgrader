import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseForm } from "./form-parser";
import { buildResponseRow, columnMapFromRubric, safeCell, SheetMappingError, type ResponseInput } from "./response-row";

const ROOT = path.resolve(process.cwd(), "../..");
const rubric = (name: string) =>
  parseForm(JSON.parse(readFileSync(path.join(ROOT, "fixtures/forms", `${name}.json`), "utf8")).fbPublicLoadData);

const map = { graderCode: "Grader code", studentCode: "Student code", commentStudent: "Comments", commentTeachers: "Notes" };
const input = (over: Partial<ResponseInput> = {}): ResponseInput => ({
  timestamp: new Date("2026-09-30T09:05:07Z"),
  email: "g@example.test",
  graderCode: "G01",
  studentCode: "900001",
  answers: {},
  ...over,
});
const base = ["Timestamp", "Grader code", "Student code"];

describe("fix 4 — duplicate normalised headers", () => {
  it("throws when a comment key appears twice in the header (two 'Comments' columns)", () => {
    const header = [...base, "Comments", "Comments", "Notes"];
    expect(() => buildResponseRow(header, input({ commentStudent: "well done" }), map)).toThrow(SheetMappingError);
    expect(() => buildResponseRow(header, input({ commentStudent: "well done" }), map)).toThrow(/Comments/);
  });

  it("throws when both comment fields resolve to the same column (two form items titled 'Comments')", () => {
    const same = { ...map, commentTeachers: "Comments" };
    expect(() =>
      buildResponseRow([...base, "Comments"], input({ commentStudent: "a", commentTeachers: "b" }), same),
    ).toThrow(/same column/);
    // ...and the parser-derived map for such a form is what triggers it
    const twin = parseForm([
      null,
      ["", [
        [1, "Grader code", null, 0, [[10, null, 1]]],
        [2, "Student code", null, 0, [[20, null, 1]]],
        [3, "Comments", null, 1, [[30, null, 0]]],
        [4, "Comments", null, 1, [[40, null, 0]]],
      ], null, null, null, null, null, null, "T"],
    ]);
    const derived = columnMapFromRubric(twin);
    expect(derived.commentStudent).toBe(derived.commentTeachers);
  });

  it("throws for an answer key that occurs twice, e.g. item 'A [B]' next to grid 'A' with row 'B'", () => {
    const form = parseForm([
      null,
      ["", [
        [1, "A [B]", null, 0, [[10, null, 1]]],
        [2, "A", null, 7, [[20, [["Yes"], ["No"]], 1, ["B"], null, null, null, null, null, null, null, [0]]]],
      ], null, null, null, null, null, null, "T"],
    ]);
    expect(form.warnings).toEqual(['Duplicate answer key: "A [B]"']);
    const header = [...base, "A [B]", "A [B]"];
    expect(() => buildResponseRow(header, input({ answers: { "A [B]": "Yes" } }), map)).toThrow(/duplicate/i);
  });

  it("throws for a duplicated rubric key even if this grade did not answer it", () => {
    const header = [...base, "Q1", "Q1"];
    expect(() => buildResponseRow(header, input(), map, { knownKeys: ["Q1", "Q2"] })).toThrow(/Q1/);
    // without the rubric we can only judge what we write, so an unrelated duplicate is tolerated
    expect(() => buildResponseRow(header, input(), map)).not.toThrow();
  });

  it("an unrelated duplicated header is still just reported when the rubric does not know it", () => {
    const built = buildResponseRow([...base, "Manual", "Manual"], input(), map, { knownKeys: ["Q1"] });
    expect(built.duplicateHeaders).toEqual(["Manual"]);
  });
});

describe("fix 8 — safeCell vs USER_ENTERED coercion", () => {
  it.each([
    ["=SUM(A1)", "'=SUM(A1)"],
    ["+1", "'+1"],
    ["-5 points", "'-5 points"],
    ["@x", "'@x"],
    ["\n=1+1", "'\n=1+1"],
    [" =1+1", "' =1+1"],
    ["\t=1", "'\t=1"],
    ["1/2", "'1/2"],
    ["12/05/2026", "'12/05/2026"],
    ["3-4", "'3-4"],
    ["3.4.2026", "'3.4.2026"],
    ["1e3", "'1e3"],
    ["1E-2", "'1E-2"],
    ["012345", "'012345"],
    ["12:30", "'12:30"],
    ["50%", "'50%"],
    ["TRUE", "'TRUE"],
    ["false", "'false"],
  ])("%j is prefixed", (input, expected) => {
    expect(safeCell(input)).toBe(expected);
  });

  it.each(["Yes", "No", "1 mistake", "2-3 mistakes", "4-6 mistakes", "940540", "Almost, with slight error", "Has visuals", "", "Grader Alpha"])(
    "%j is left alone",
    (v) => {
      expect(safeCell(v)).toBe(v);
    },
  );

  it("every option string of the four real form fixtures round-trips unchanged", () => {
    let count = 0;
    for (const name of ["task-1", "task-2", "task-3.1", "task-3.2"]) {
      for (const unit of rubric(name).units) {
        for (const option of unit.options) {
          count += 1;
          expect(safeCell(option), `${name}: ${option}`).toBe(option);
        }
      }
    }
    expect(count).toBeGreaterThan(100);
  });

  it("never touches the timestamp cell", () => {
    const built = buildResponseRow(base, input(), map);
    expect(built.row[0]).toBe("30/09/2026 12:05:07"); // looks like a date/time and must stay a real date for Sheets
  });
});
