import { describe, expect, it } from "vitest";
import { tallinnTime } from "@/lib/notify/grade-by";
import { parseResponsesSheet, ResponsesSheetError, sheetTimestamp } from "./parse";
import { RESPONSE_CRITERIA, SYNTHETIC_SUBMISSIONS, syntheticResponsesSheet } from "./testing/fixture";

describe("sheetTimestamp", () => {
  it("reads dd/MM/yyyy HH:mm:ss as Tallinn wall clock (summer and winter time)", () => {
    expect(sheetTimestamp("05/03/2026 14:30:05")).toBe(tallinnTime("2026-03-05", 14, 30, 5).getTime());
    expect(sheetTimestamp("5/7/2026 9:05:00")).toBe(tallinnTime("2026-07-05", 9, 5, 0).getTime());
  });

  it("reads an .xlsx date cell (wall clock stored as UTC) the same way", () => {
    expect(sheetTimestamp(new Date(Date.UTC(2026, 2, 5, 14, 30, 5)))).toBe(tallinnTime("2026-03-05", 14, 30, 5).getTime());
  });

  it("rejects anything else", () => {
    for (const bad of ["", "2026-03-05", "32/01/2026 10:00:00", "05/13/2026 10:00:00", 42, null]) expect(sheetTimestamp(bad)).toBeNull();
  });
});

describe("parseResponsesSheet", () => {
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
