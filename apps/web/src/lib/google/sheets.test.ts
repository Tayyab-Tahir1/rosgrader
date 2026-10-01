import { SafeModeBlocked } from "@/lib/safety/guard";
import { fixedSafety } from "@/lib/safety/runtime";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normKey, parseForm, type Rubric } from "./form-parser";
import {
  buildResponseRow,
  columnMapFromRubric,
  formatTimestamp,
  safeCell,
  SheetMappingError,
  validateResponse,
  type ResponseInput,
} from "./response-row";
import { appendRow, readHeader, readWeights, SheetsApiError, SheetsClient, tabRange, type FetchLike } from "./sheets";
import { answerValue, parseNumber, scoreFromWeights, weightFor, weightsFromRows } from "./weights";

const ROOT = path.resolve(process.cwd(), "../..");
const json = <T>(rel: string): T => JSON.parse(readFileSync(path.join(ROOT, rel), "utf8"));
const rubric = (name: string): Rubric => parseForm(json<{ fbPublicLoadData: unknown }>(`fixtures/forms/${name}.json`).fbPublicLoadData);

const SHEET = "1SyntheticSheetIdForTask2AbCdEfGhIjKlMnOp";
const header = json<{ values: string[][] }>("fixtures/google/task-2-header.json").values[0];
const numeric = json<{ values: unknown[][] }>("fixtures/google/task-2-numeric.json");
const appended = json<unknown>("fixtures/google/task-2-append-response.json");
const forbidden = json<unknown>("fixtures/google/error-403.json");
const task2 = rubric("task-2");
const map2 = columnMapFromRubric(task2);

interface Recorded {
  url: string;
  method?: string;
  auth?: string;
  body?: string;
}
function fakeSheets(routes: (req: Recorded) => Response) {
  const calls: Recorded[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const req = {
      url,
      method: init?.method,
      auth: new Headers(init?.headers).get("authorization") ?? undefined,
      body: init?.body as string | undefined,
    };
    calls.push(req);
    return routes(req);
  };
  const client = new SheetsClient({ getAccessToken: async () => "ya29.synthetic" }, fetchImpl, fixedSafety(false));
  return { client, calls };
}
const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });

const input = (over: Partial<ResponseInput> = {}): ResponseInput => ({
  timestamp: new Date("2026-09-30T09:05:07Z"),
  email: "grader@example.test",
  graderCode: "G01",
  studentCode: "900001",
  answers: Object.fromEntries(task2.units.filter((u) => u.options.length > 0).map((u) => [u.rowKey, u.options[0]])),
  commentStudent: "Nice work",
  commentTeachers: "Row 4 is ambiguous",
  ...over,
});

describe("SheetsClient", () => {
  it("reads the header from row 1 of the quoted tab, authenticated as the service account", async () => {
    const { client, calls } = fakeSheets(() => ok({ values: [header] }));
    expect(await readHeader(client, SHEET, "Form responses 1")).toEqual(header);
    expect(calls[0].url).toBe(
      `https://sheets.googleapis.com/v4/spreadsheets/${SHEET}/values/${encodeURIComponent("'Form responses 1'!1:1")}`,
    );
    expect(calls[0].auth).toBe("Bearer ya29.synthetic");
    expect(tabRange("Bob's tab", "A1")).toBe("'Bob''s tab'!A1");
  });

  it("returns an empty header for an empty sheet", async () => {
    const { client } = fakeSheets(() => ok({ range: "x" }));
    expect(await readHeader(client, SHEET)).toEqual([]);
  });

  it("appends one USER_ENTERED row and reports its sheet row", async () => {
    const { client, calls } = fakeSheets(() => ok(appended));
    const res = await appendRow(client, SHEET, "Form responses 1", ["a", "b"]);
    expect(res).toEqual({ sheetRow: 5 });
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toContain(":append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS");
    expect(JSON.parse(calls[0].body!)).toEqual({ majorDimension: "ROWS", values: [["a", "b"]] });
  });

  it("surfaces permission errors with the fix, and never retries an append", async () => {
    const { client, calls } = fakeSheets(() => new Response(JSON.stringify(forbidden), { status: 403 }));
    const err = await appendRow(client, SHEET, "Form responses 1", ["x"]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SheetsApiError);
    expect((err as SheetsApiError).status).toBe(403);
    expect((err as Error).message).toMatch(/share the spreadsheet/);
    expect(calls).toHaveLength(1);
  });

  it("validates the spreadsheet id and the payload shape", async () => {
    const { client } = fakeSheets(() => ok({ values: "nope" }));
    await expect(readHeader(client, "../../etc")).rejects.toThrow(/Invalid spreadsheet id/);
    await expect(readHeader(client, SHEET)).rejects.toThrow(/Unexpected Sheets payload/);
    const noRange = fakeSheets(() => ok({ updates: {} }));
    await expect(appendRow(noRange.client, SHEET, "T", [])).rejects.toBeInstanceOf(SheetsApiError);
  });

  it("reads weights from the Numeric tab (row 1 headers, row 2 weights)", async () => {
    const { client, calls } = fakeSheets(() => ok(numeric));
    const weights = await readWeights(client, SHEET);
    expect(decodeURIComponent(calls[0].url)).toContain("'Numeric'!1:2");
    expect(weights.size).toBe(29);
    const first = task2.units.find((u) => u.row !== null)!;
    expect(weightFor(weights, first.rowKey)).toBe(4);
    expect(weightFor(weights, "Timestamp")).toBeUndefined();
  });
});

describe("weights and scoring", () => {
  it("parses spreadsheet numbers", () => {
    expect(parseNumber("-3")).toBe(-3);
    expect(parseNumber("−5")).toBe(-5);
    expect(parseNumber("2,5")).toBe(2.5);
    expect(parseNumber("")).toBeNull();
    expect(parseNumber("Weights")).toBeNull();
    expect(parseNumber(4)).toBe(4);
  });

  it("maps answers to [0,1] by option position", () => {
    expect(answerValue("Yes", ["Yes", "No"])).toBe(1);
    expect(answerValue("No", ["Yes", "No"])).toBe(0);
    expect(answerValue("Almost", ["Yes", "Almost", "No"])).toBe(0.5);
    expect(answerValue("2-3 mistakes", ["All correct", "1 mistake", "2-3 mistakes", "4-6 mistakes"])).toBeCloseTo(1 / 3);
    expect(answerValue("weird", ["Yes", "No"])).toBe(0);
  });

  it("scores rewards and penalties from weights", () => {
    const rows = [["Criterion 2. The script  \"random_walker.py\" [Creates a node called \"walker\"]", "B", "C"], ["Weights", "-3", "4"]];
    const weights = weightsFromRows([["Q [a]", "Q [b]", "Q [c]"], ["-3", "4", ""]]);
    const r = { units: [
      { rowKey: "Q [a]", options: ["Yes", "No"] },
      { rowKey: "Q [b]", options: ["Yes", "Almost", "No"] },
    ] } as unknown as Rubric;
    expect(rows).toHaveLength(2);
    expect(scoreFromWeights(weights, { "Q [a]": "No", "Q [b]": "Almost" }, r).points).toBe(-3 + 2);
    expect(scoreFromWeights(weights, { "Q [a]": "Yes", "Q [b]": "Yes" }, r).points).toBe(4);
    expect(scoreFromWeights(weights, { "Q [z]": "Yes" }, r).lines).toEqual([]);
  });

  it("scores a blank answer as 0 — no penalty, no credit (decision 2026-09-30)", () => {
    const r = { units: [{ rowKey: "Q [a]", options: ["Yes", "No"] }] } as unknown as Rubric;
    const weights = weightsFromRows([["Q [a]"], ["-3"]]);
    expect(scoreFromWeights(weights, { "Q [a]": "" }, r)).toEqual({ points: 0, lines: [] });
    expect(scoreFromWeights(weights, { "Q [a]": "No" }, r).points).toBe(-3);
  });

  it("rounds the total to 2 decimals, half away from zero", () => {
    const r = { units: [{ rowKey: "Q [a]", options: ["a", "b", "c", "d"] }] } as unknown as Rubric;
    const weights = weightsFromRows([["Q [a]"], ["-1"]]);
    expect(scoreFromWeights(weights, { "Q [a]": "b" }, r).points).toBe(-0.33);
  });

  it("scores a full task-2 response from the fixture weights", () => {
    const weights = weightsFromRows(numeric.values);
    const all = scoreFromWeights(weights, input().answers, task2);
    const positives = [...weights.values()].filter((w) => w > 0).reduce((a, b) => a + b, 0);
    expect(all.points).toBe(positives); // best answer everywhere: all rewards earned, no penalties
    expect(all.lines.length).toBe(29);
  });
});

describe("buildResponseRow", () => {
  it("derives the fixed columns from the form for all four tasks", () => {
    expect(columnMapFromRubric(rubric("task-1"))).toEqual({
      graderCode: "Code of the student grading (your student code)",
      studentCode: "Code of the student to grade",
      commentStudent: expect.stringMatching(/^Comments to the student/),
      commentTeachers: expect.stringMatching(/^Comments to the teachers/),
    });
    expect(columnMapFromRubric(rubric("task-3.2"))).toMatchObject({ graderCode: "Grader", studentCode: "Student number" });
    expect(columnMapFromRubric(rubric("task-3.1")).commentTeachers).toMatch(/^Comments to the teachers/);
  });

  it("puts every value in its matching column", () => {
    const built = buildResponseRow(header, input(), map2, { knownKeys: task2.units.map((u) => u.rowKey) });
    const at = (key: string) => built.row[header.indexOf(key)];
    expect(built.row).toHaveLength(header.length);
    expect(built.row[0]).toBe("30/09/2026 12:05:07");
    expect(built.row[1]).toBe("grader@example.test");
    expect(at(map2.graderCode)).toBe("G01");
    expect(at(map2.studentCode)).toBe("900001");
    expect(at(map2.commentStudent!)).toBe("Nice work");
    expect(at(map2.commentTeachers!)).toBe("Row 4 is ambiguous");
    const grid = task2.units.filter((u) => u.row !== null);
    expect(grid.every((u) => at(u.rowKey) === u.options[0])).toBe(true);
    expect(built.extraColumns).toEqual([]);
    expect(built.emailColumn).toBe(true);
    expect(built.duplicateHeaders).toEqual([]);
  });

  it("matches header text ignoring whitespace differences", () => {
    const messy = header.map((h) => h.replace(/ /g, "  ") + " ");
    const built = buildResponseRow(messy, input(), map2);
    expect(built.row[messy.findIndex((h) => normKey(h) === normKey(map2.studentCode))]).toBe("900001");
  });

  it("fails loudly when an answered key has no column", () => {
    const stripped = header.filter((h) => !h.includes("Creates a node called"));
    const err = (() => {
      try {
        buildResponseRow(stripped, input(), map2);
      } catch (e) {
        return e as SheetMappingError;
      }
    })();
    expect(err).toBeInstanceOf(SheetMappingError);
    expect(err!.missing).toHaveLength(2); // walker + position_calculator node-name rows
    expect(err!.message).toMatch(/no column for/);
  });

  it("fails when the timestamp or code columns are missing", () => {
    expect(() => buildResponseRow(header.slice(1), input(), map2)).toThrow(/Timestamp/);
    expect(() => buildResponseRow(header.filter((h) => h !== map2.studentCode), input(), map2)).toThrow(/Code of the student to grade/);
  });

  it("reports extra columns nobody filled", () => {
    const built = buildResponseRow([...header, "Manual note"], input(), map2, { knownKeys: task2.units.map((u) => u.rowKey) });
    expect(built.extraColumns).toContain("Manual note");
    expect(built.row.at(-1)).toBe("");
  });

  it("refuses a duplicated header for any key it writes (see fix 4) but reports unrelated duplicates", () => {
    expect(() => buildResponseRow([...header, header[2]], input(), map2)).toThrow(/duplicate columns/);
    const built = buildResponseRow([...header, "Manual", "Manual"], input(), map2);
    expect(built.duplicateHeaders).toEqual(["Manual"]);
  });

  it("works for a form without an email column (Task 3.2 style)", () => {
    const r32 = rubric("task-3.2");
    const h = r32.units.map((u) => u.rowKey);
    const built = buildResponseRow(["Timestamp", ...h], { ...input({ graderCode: "Grader Alpha", answers: {} }), commentStudent: "ok" }, columnMapFromRubric(r32));
    expect(built.emailColumn).toBe(false);
    expect(built.row[1]).toBe("Grader Alpha");
  });

  it("neutralises formula injection and preserves leading zeros", () => {
    expect(safeCell("=HYPERLINK(\"x\")")).toBe("'=HYPERLINK(\"x\")");
    expect(safeCell("-5 points")).toBe("'-5 points");
    expect(safeCell("+1")).toBe("'+1");
    expect(safeCell("@sum")).toBe("'@sum");
    expect(safeCell("012345")).toBe("'012345");
    expect(safeCell("900001")).toBe("900001");
    expect(safeCell("Yes")).toBe("Yes");
    const built = buildResponseRow(header, input({ commentStudent: "=1+1" }), map2);
    expect(built.row[header.indexOf(map2.commentStudent!)]).toBe("'=1+1");
  });

  it("formats timestamps in the sheet's locale and time zone (DST aware)", () => {
    expect(formatTimestamp(new Date("2026-09-30T09:05:07Z"))).toBe("30/09/2026 12:05:07");
    expect(formatTimestamp(new Date("2026-12-10T09:05:07Z"))).toBe("10/12/2026 11:05:07");
    expect(formatTimestamp(new Date("2026-01-01T22:30:00Z"), "UTC")).toBe("01/01/2026 22:30:00");
    expect(formatTimestamp(new Date("2026-06-30T21:30:00Z"))).toBe("01/07/2026 00:30:00");
  });
});

describe("validateResponse", () => {
  it("accepts a well-formed grade", () => {
    expect(validateResponse(task2, input({ graderCode: "G01" }))).toEqual([]);
  });

  it("flags unknown keys, invalid options and missing required rows", () => {
    const answers: Record<string, string> = { ...input().answers, "Nope [x]": "Yes" };
    const firstKey = task2.units.find((u) => u.row !== null)!.rowKey;
    answers[firstKey] = "Maybe";
    const second = task2.units.filter((u) => u.row !== null)[1].rowKey;
    delete answers[second];
    const issues = validateResponse(task2, input({ answers }));
    expect(issues).toEqual(
      expect.arrayContaining([
        { key: "Nope [x]", problem: "unknown_key" },
        { key: firstKey, problem: "invalid_option", detail: "Maybe" },
        { key: second, problem: "missing_required" },
      ]),
    );
  });

  it("requires dropdown identity fields to use the form's own values (Task 3.2)", () => {
    const r32 = rubric("task-3.2");
    const good = r32.items[0].options[0];
    const answers = Object.fromEntries(r32.units.filter((u) => u.row !== null).map((u) => [u.rowKey, u.options[0]]));
    expect(validateResponse(r32, input({ graderCode: good, studentCode: r32.items[1].options[0], answers }))).toEqual([]);
    expect(validateResponse(r32, input({ graderCode: "Somebody Else", studentCode: r32.items[1].options[0], answers }))).toEqual([
      { key: "Grader", problem: "invalid_option", detail: "Somebody Else" },
    ]);
  });
});

describe("serviceAccountAuth", () => {
  it("requires GOOGLE_SA_JSON", async () => {
    const { serviceAccountAuth } = await import("./sheets");
    await expect(serviceAccountAuth(undefined)).rejects.toThrow(/GOOGLE_SA_JSON/);
  });
});

describe("SheetsClient safe mode (defence in depth)", () => {
  const SANDBOX = "1SandboxCopyOfTheSheet0123456789";
  const REAL = "1RealResponsesSheet0123456789ab";
  function setup(safe: boolean, sheets: string[] = []) {
    const urls: string[] = [];
    const client = new SheetsClient({ getAccessToken: async () => "t" }, async (url) => {
      urls.push(url);
      return new Response(JSON.stringify({ updates: { updatedRange: "'Form responses 1'!A9:Z9" } }), { status: 200 });
    }, fixedSafety(safe, { sheets }));
    return { client, urls };
  }

  it("blocks an append to a real sheet with 0 requests", async () => {
    const { client, urls } = setup(true, [SANDBOX]);
    await expect(client.appendValues(REAL, "Form responses 1", ["x"])).rejects.toBeInstanceOf(SafeModeBlocked);
    await expect(appendRow(client, REAL, "Form responses 1", ["x"])).rejects.toBeInstanceOf(SafeModeBlocked);
    expect(urls).toHaveLength(0);
  });

  it("appends to an allowlisted copy, and reads are never affected", async () => {
    const { client, urls } = setup(true, [SANDBOX]);
    await expect(client.appendValues(SANDBOX, "Form responses 1", ["x"])).resolves.toEqual({ sheetRow: 9 });
    await client.getValues(REAL, "Numeric!1:2");
    expect(urls).toHaveLength(2);
  });

  it("live mode appends anywhere", async () => {
    const { client } = setup(false);
    await expect(client.appendValues(REAL, "Form responses 1", ["x"])).resolves.toEqual({ sheetRow: 9 });
  });
});
