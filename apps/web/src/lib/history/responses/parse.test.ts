import { describe, expect, it } from "vitest";
import { tallinnTime } from "@/lib/notify/grade-by";
import { parseResponsesSheet, pickResponseTabs, ResponsesSheetError, sheetTimestamp } from "./parse";
import { RESPONSE_CRITERIA, SYNTHETIC_SUBMISSIONS, syntheticResponsesSheet } from "./testing/fixture";

describe("sheetTimestamp", () => {
  it("reads dd/MM/yyyy HH:mm:ss as Tallinn wall clock (summer and winter time)", () => {
    expect(sheetTimestamp("05/03/2026 14:30:05")).toBe(tallinnTime("2026-03-05", 14, 30, 5).getTime());
    expect(sheetTimestamp("5/7/2026 9:05:00")).toBe(tallinnTime("2026-07-05", 9, 5, 0).getTime());
  });

  it("reads an .xlsx date cell (wall clock stored as UTC) the same way", () => {
    expect(sheetTimestamp(new Date(Date.UTC(2026, 2, 5, 14, 30, 5)))).toBe(tallinnTime("2026-03-05", 14, 30, 5).getTime());
  });

  it("reads a Sheets serial number (UNFORMATTED_VALUE / SERIAL_NUMBER) the same way", () => {
    // 46086 = 2026-03-05 in the 1899-12-30 epoch; 14:30:05 = 52205 s
    expect(sheetTimestamp(46086 + 52205 / 86400)).toBe(tallinnTime("2026-03-05", 14, 30, 5).getTime());
  });

  it("rounds to the nearest second identically on both paths (14:30:05.6 → :06)", () => {
    const expected = tallinnTime("2026-03-05", 14, 30, 6).getTime();
    expect(sheetTimestamp(new Date(Date.UTC(2026, 2, 5, 14, 30, 5, 600)))).toBe(expected);
    expect(sheetTimestamp(46086 + 52205.6 / 86400)).toBe(expected);
  });

  it("an impossible or out-of-range date is null, never an error (31/02, 1999, 1899)", () => {
    expect(sheetTimestamp("31/02/2026 10:00:00")).toBeNull();
    expect(sheetTimestamp("05/03/1999 10:00:00")).toBeNull();
    expect(sheetTimestamp(new Date(Date.UTC(1899, 11, 31, 10, 0, 0)))).toBeNull();
    expect(sheetTimestamp(new Date(Date.UTC(1999, 2, 5, 10, 0, 0)))).toBeNull();
    expect(sheetTimestamp(1)).toBeNull(); // serial 1 = 1899-12-31
    for (const huge of [1e300, -1e300, Number.MAX_VALUE, Infinity, NaN]) expect(sheetTimestamp(huge)).toBeNull();
  });

  it("rejects anything else", () => {
    for (const bad of ["", "2026-03-05", "32/01/2026 10:00:00", "05/13/2026 10:00:00", 42, null]) expect(sheetTimestamp(bad)).toBeNull();
  });
});

describe("pickResponseTabs (the same rule for the Sheets API and the upload)", () => {
  it("Numeric by name; the responses tab by its English or localised name, else the first other tab", () => {
    expect(pickResponseTabs(["Form responses 1", "Numeric"])).toEqual({ responses: "Form responses 1", numeric: "Numeric" });
    expect(pickResponseTabs(["Numeric", "Réponses au formulaire 1"])).toEqual({ responses: "Réponses au formulaire 1", numeric: "Numeric" });
    expect(pickResponseTabs(["Vormi vastused 1"])).toEqual({ responses: "Vormi vastused 1", numeric: null });
    expect(pickResponseTabs(["Sheet1", " numeric "])).toEqual({ responses: "Sheet1", numeric: " numeric " });
    expect(pickResponseTabs(["Numeric"])).toEqual({ responses: null, numeric: "Numeric" });
  });
});

describe("parseResponsesSheet", () => {
  it("one bad timestamp skips that row with a reason; the rest still import", () => {
    const tabs = syntheticResponsesSheet();
    const rows = tabs.responses.map((r, i) => (i === 2 ? ["31/02/2026 10:00:00", ...r.slice(1)] : r));
    const out = parseResponsesSheet({ responses: rows, numeric: tabs.numeric });
    expect(out.submissions.length).toBeGreaterThanOrEqual(SYNTHETIC_SUBMISSIONS.length - 1);
    expect(out.skipped).toContainEqual({ row: 3, reason: "no readable timestamp" });
  });

  it("pairs a Numeric row whose timestamp is one second off (rounding on the other path)", () => {
    const tabs = syntheticResponsesSheet([SYNTHETIC_SUBMISSIONS[0]]);
    const numeric = tabs.numeric.map((r) => (r[0] === "05/03/2026 14:30:05" ? ["05/03/2026 14:30:06", ...r.slice(1)] : r));
    const { submissions } = parseResponsesSheet({ responses: tabs.responses, numeric });
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({ grade: 72.5, commentTeachers: "Borderline on criterion 4." });
  });

  it("two graders grading the same student in the same second each get their own Numeric grade", () => {
    const a = { ...SYNTHETIC_SUBMISSIONS[0], grade: 70 };
    const b = { ...SYNTHETIC_SUBMISSIONS[0], email: "grader.charlie@example.test", graderCode: "900003", grade: 40 };
    const { submissions } = parseResponsesSheet(syntheticResponsesSheet([a, b]));
    expect(submissions.map((s) => [s.graderEmail, s.grade])).toEqual([
      ["grader.alpha@example.test", 70],
      ["grader.charlie@example.test", 40],
    ]);
  });

  it("a Numeric tab without the email column still pairs by time and student when that is unambiguous", () => {
    const tabs = syntheticResponsesSheet();
    const numeric = tabs.numeric.map((r) => [r[0], ...r.slice(2)]); // no email column
    const { submissions } = parseResponsesSheet({ responses: tabs.responses, numeric });
    expect(submissions).toHaveLength(SYNTHETIC_SUBMISSIONS.length);
    expect(submissions.find((s) => s.studentCode === "100002")).toMatchObject({ grade: 81, commentStudent: "Remove the build folder." });
  });

  it("codes that arrive as numbers (unformatted reads) keep their leading zeros", () => {
    const tabs = syntheticResponsesSheet([{ ...SYNTHETIC_SUBMISSIONS[0], studentCode: "012345", graderCode: "000777" }]);
    const asNumbers = (rows: unknown[][], from: number) => rows.map((r, i) => (i < from ? r : r.map((c, j) => (j === 2 || j === 3 ? Number(c) : c))));
    const { submissions } = parseResponsesSheet({ responses: asNumbers(tabs.responses, 1), numeric: asNumbers(tabs.numeric, 2) });
    expect(submissions[0]).toMatchObject({ studentCode: "012345", graderCode: "000777", grade: 72.5 });
  });

  it("a grade outside 0–1000 is skipped with a reason, the grading kept without it", () => {
    const tabs = syntheticResponsesSheet([{ ...SYNTHETIC_SUBMISSIONS[0], grade: 1e9 }, { ...SYNTHETIC_SUBMISSIONS[1], grade: -5 }]);
    const out = parseResponsesSheet(tabs);
    expect(out.submissions.map((s) => s.grade)).toEqual([null, null]);
    expect(out.skipped.map((s) => s.reason)).toEqual(["Numeric tab: grade out of range", "Numeric tab: grade out of range"]);
  });

  it("pairs each responses row with its Numeric row by timestamp + student code", () => {
    const { submissions } = parseResponsesSheet(syntheticResponsesSheet());
    expect(submissions).toHaveLength(SYNTHETIC_SUBMISSIONS.length);
    const first = submissions[0];
    expect(first).toMatchObject({
      row: 2,
      at: tallinnTime("2026-03-05", 14, 30, 5).getTime(),
      graderEmail: "grader.alpha@example.test",
      graderCode: "900001",
      studentCode: "100001",
      commentStudent: "Good structure; check the wheel spacing.",
      commentTeachers: "Borderline on criterion 4.",
      grade: 72.5,
    });
    expect(first.answers).toEqual({ [RESPONSE_CRITERIA[0]]: "Yes", [RESPONSE_CRITERIA[1]]: "Yes", [RESPONSE_CRITERIA[2]]: "No" });
  });

  it("keeps the digits of a grader code with a suffix, and only a 6-digit student code", () => {
    const { submissions } = parseResponsesSheet(
      syntheticResponsesSheet([{ ...SYNTHETIC_SUBMISSIONS[1] }, { ...SYNTHETIC_SUBMISSIONS[0], studentCode: "12345" }, { ...SYNTHETIC_SUBMISSIONS[0], at: "07/03/2026 10:00:00", studentCode: " 100004 " }]),
    );
    expect(submissions.find((s) => s.graderCodeRaw === "900002IAPM")).toMatchObject({ graderCode: "900002" });
    expect(submissions.find((s) => s.studentCodeRaw === "12345")).toMatchObject({ studentCode: null });
    expect(submissions.find((s) => s.studentCodeRaw === "100004")?.studentCode).toBe("100004");
  });

  it("reads localised headers (Horodateur, Adresse e-mail)", () => {
    const { submissions } = parseResponsesSheet(syntheticResponsesSheet(SYNTHETIC_SUBMISSIONS, { localised: true }));
    expect(submissions[0]).toMatchObject({ graderEmail: "grader.alpha@example.test", grade: 72.5 });
  });

  it("a row without a Numeric grade has grade null; a Numeric row without a response is kept with no answers", () => {
    const tabs = syntheticResponsesSheet();
    const { submissions } = parseResponsesSheet(tabs);
    expect(submissions.find((s) => s.studentCode === "100003")?.grade).toBeNull();
    const onlyNumeric = parseResponsesSheet({ responses: tabs.responses.slice(0, 2), numeric: tabs.numeric });
    expect(onlyNumeric.submissions).toHaveLength(SYNTHETIC_SUBMISSIONS.length);
    expect(onlyNumeric.submissions.find((s) => s.studentCode === "100002")).toMatchObject({ grade: 81, answers: {} });
  });

  it("works without a Numeric tab (no grades)", () => {
    const { submissions } = parseResponsesSheet({ responses: syntheticResponsesSheet().responses, numeric: null });
    expect(submissions.every((s) => s.grade === null)).toBe(true);
  });

  it("skips rows without a readable timestamp and reports them", () => {
    const tabs = syntheticResponsesSheet();
    tabs.responses.push(["not a date", "x@example.test", "1", "100009"]);
    const out = parseResponsesSheet(tabs);
    expect(out.skipped).toEqual([{ row: tabs.responses.length, reason: "no readable timestamp" }]);
  });

  it("clips long cells and refuses a sheet that is not a responses sheet", () => {
    const tabs = syntheticResponsesSheet([{ ...SYNTHETIC_SUBMISSIONS[0], commentStudent: "x".repeat(20_000) }]);
    expect(parseResponsesSheet(tabs).submissions[0].commentStudent).toHaveLength(5000);
    expect(() => parseResponsesSheet({ responses: [["Name", "Points"]], numeric: null })).toThrow(ResponsesSheetError);
    expect(() => parseResponsesSheet({ responses: [], numeric: null })).toThrow(ResponsesSheetError);
  });
});

/** Task 1's real Numeric shape: French headers, one criterion column, and "Total " (trailing space) last. */
function task1Numeric(rows: { at: string; email: string; grader: string; student: string; points: number; total: number | string }[], trailing = 0) {
  const empty = Array.from({ length: trailing }, () => "");
  return [
    ["Horodateur", "Adresse e-mail", "Code of the student grading (only the six numbers)", "Code of the student to grade (only six numbers)", "Criterion 1.", "Comments to the student", "Total ", ...empty],
    ...rows.map((r) => [r.at, r.email, r.grader, r.student, r.points, "", r.total, ...empty]),
  ];
}
const TASK1_RESPONSES = [
  ["Horodateur", "Adresse e-mail", "Code of the student grading (only the six numbers)", "Code of the student to grade (only six numbers)", "Criterion 1. [Nodes]", "Comments to the student"],
  ["05/03/2026 14:30:05", "alias.a@example.test", "900001", "100001", "Yes", "Fine."],
  ["06/03/2026 09:00:00", "alias.b@example.test", "900002", "100002", "No", ""],
];

describe("the Numeric tab's grade column (real sheets: “Total ”, “Grade”, styled empty columns after it)", () => {
  const numericRows = [
    { at: "05/03/2026 14:30:05", email: "alias.a@example.test", grader: "900001", student: "100001", points: 4, total: 80 },
    { at: "06/03/2026 09:00:00", email: "alias.b@example.test", grader: "900002", student: "100002", points: 2, total: 40 },
  ];

  it("reads “Total ” (trimmed, any case) even with empty columns after it", () => {
    const out = parseResponsesSheet({ responses: TASK1_RESPONSES, numeric: task1Numeric(numericRows, 10) });
    expect(out.submissions.map((s) => s.grade)).toEqual([80, 40]);
    expect(out.warnings).toEqual([]);
  });

  it("still reads “Grade” as the last column (Task 3.1's tab)", () => {
    const numeric = task1Numeric(numericRows, 3).map((r, i) => (i === 0 ? r.map((h) => (h === "Total " ? "Grade" : h)) : r));
    expect(parseResponsesSheet({ responses: TASK1_RESPONSES, numeric }).submissions.map((s) => s.grade)).toEqual([80, 40]);
  });

  it("with no known name, falls back to the last non-empty header, not a trailing empty column", () => {
    const numeric = task1Numeric(numericRows, 10).map((r, i) => (i === 0 ? r.map((h) => (h === "Total " ? "Final mark" : h)) : r));
    expect(parseResponsesSheet({ responses: TASK1_RESPONSES, numeric }).submissions.map((s) => s.grade)).toEqual([80, 40]);
  });

  it("when that column holds no numbers, says so once — no per-row “without a grade”", () => {
    const numeric = task1Numeric(numericRows.map((r) => ({ ...r, total: "" })), 10).map((r, i) => (i === 0 ? r.map((h) => (h === "Total " ? "Remarks" : h)) : r));
    const out = parseResponsesSheet({ responses: TASK1_RESPONSES, numeric });
    expect(out.warnings).toEqual(["No grade column found in the Numeric tab"]);
    expect(out.gradeColumn).toBe(false);
    expect(out.submissions.map((s) => s.grade)).toEqual([null, null]);
  });

  it("ignores Numeric rows after the data (no timestamp, codes or email; codes of 0), but reports rows that carry data once", () => {
    const numeric = [...task1Numeric(numericRows), ["", "", "", "", 0, "", 0], ["", "", 0, 0, 0, "", 0], ["", "", "", "100003", 3, "", 60]];
    const out = parseResponsesSheet({ responses: TASK1_RESPONSES, numeric });
    expect(out.skipped).toEqual([]);
    expect(out.warnings).toEqual(["1 Numeric row has no timestamp and could not be paired with a response — its grade was not read."]);
    expect(out.submissions.map((s) => s.grade)).toEqual([80, 40]);
  });
});
