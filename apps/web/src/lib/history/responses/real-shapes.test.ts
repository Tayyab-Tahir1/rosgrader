import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { memoryDb, testEnv } from "@/test/helpers";
import { addGraderLink } from "./links";
import { parseResponsesSheet } from "./parse";
import { planResponses, UPLOAD_REF } from "./plan";
import { type RealShape, realShapeXlsx, SHAPE_EMAILS, SHAPE_ROWS } from "./testing/real-shapes";
import { responsesWorld } from "./testing/world";
import { readResponsesWorkbook } from "./xlsx";

/**
 * The three real downloads' layouts (synthetic data): every matched row has its grade, the one student not in the
 * course is the only unmatched one, and once the admin links the sheet emails no grader is unmatched.
 */
describe.each<RealShape>(["task1", "task2", "task31"])("the %s download", (shape) => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
  });

  const read = async () => parseResponsesSheet(await readResponsesWorkbook(await realShapeXlsx(shape)));
  const plan = async () => planResponses(db, w.admin, w.t1.id, await read(), { kind: "upload", ref: UPLOAD_REF });

  it("parses every submission with its grade, nothing skipped, no warnings", async () => {
    const parsed = await read();
    expect(parsed.submissions.map((s) => [s.studentCode, s.grade])).toEqual(SHAPE_ROWS.map((r) => [String(r.studentCode), r.grade]));
    expect(parsed.skipped).toEqual([]);
    expect(parsed.warnings).toEqual([]);
  });

  it("matches all but the student not in the course, every one with a grade; linking the emails leaves no grader unmatched", async () => {
    const before = await plan();
    expect(before.counts).toMatchObject({ rows: 5, matched: 4, unmatchedStudent: 1, noGrade: 0, duplicates: 1 });
    expect(before.entries.every((e) => e.grade !== null)).toBe(true);
    expect(before.unmatchedEmails).toEqual([...SHAPE_EMAILS]);
    addGraderLink(db, w.admin, { email: SHAPE_EMAILS[0], target: { kind: "user", userId: w.alpha.id } }, w.now);
    addGraderLink(db, w.admin, { email: SHAPE_EMAILS[1], target: { kind: "user", userId: w.bravo.id } }, w.now);
    addGraderLink(db, w.admin, { email: SHAPE_EMAILS[2], target: { kind: "pending", pendingGraderId: w.helper.id } }, w.now);
    const after = await plan();
    expect(after.counts).toMatchObject({ unmatchedGrader: 0, codeOnly: 0 });
    expect(after.unmatchedEmails).toEqual([]);
  });
});

describe("the task2 download's details", () => {
  it("keeps Bonus apart: shown with the answers, never in the grade", async () => {
    const parsed = parseResponsesSheet(await readResponsesWorkbook(await realShapeXlsx("task2")));
    const withBonus = parsed.submissions.find((s) => s.studentCode === "100002");
    expect(withBonus).toMatchObject({ grade: 81, answers: expect.objectContaining({ Bonus: "2" }) });
    expect(parsed.submissions.filter((s) => "Bonus" in s.answers)).toHaveLength(1);
  });

  it("rows that pair neither by email + code nor by position: one warning, not one per row", async () => {
    // the responses tab in another order, one code corrected there: two Numeric rows (the same grader/student twice,
    // so not unique) find no response at their position with the same codes
    const reordered = [SHAPE_ROWS[1], SHAPE_ROWS[0], SHAPE_ROWS[2], { ...SHAPE_ROWS[3], studentCode: 100003 }, SHAPE_ROWS[4]];
    const responses = (await readResponsesWorkbook(await realShapeXlsx("task2", reordered))).responses;
    const numeric = (await readResponsesWorkbook(await realShapeXlsx("task2"))).numeric;
    const out = parseResponsesSheet({ responses, numeric });
    expect(out.warnings).toEqual(["2 Numeric rows have no timestamp and could not be paired with a response — their grades were not read."]);
    expect(out.skipped).toEqual([]);
    expect(out.submissions.filter((s) => s.grade !== null).map((s) => s.studentCode)).toEqual(["100002", "100003", "199999"]);
  });
});
