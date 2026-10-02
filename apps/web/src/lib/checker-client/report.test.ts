import { describe, expect, it } from "vitest";
import { checkCounts, parseReport, peerDirName, peerStudentId, similarityHits, similarityLevel } from "./report";

const row = (key: string, basis: "auto" | "needs_human", answer: string | null, checks: string[] = []) => ({
  item_title: "Criterion 1",
  row: key,
  row_key: `Criterion 1 [${key}]`,
  row_key_norm: `Criterion 1 [${key}]`,
  answer,
  confidence: answer ? 0.9 : 0,
  basis,
  check_ids: checks,
  explanation: "",
});

const REPORT = {
  schema_version: "1",
  status: "ok",
  task_id: "task-2",
  future_field: { ignored: true },
  checks: [
    { id: "a", title: "A", status: "pass", summary: "", evidence: [] },
    { id: "b", title: "B", status: "fail", summary: "", evidence: [{ path: "x.py", line: 3, excerpt: "x" }] },
  ],
  rubric: [row("r1", "auto", "Yes", ["a"]), row("r2", "auto", "No", ["b"]), row("r3", "needs_human", "Yes"), row("r4", "auto", null)],
  similarity: [
    { peer_id: "student-12", score: 0.62, shared_files: ["random_walker.py"] },
    { peer_id: "_template", score: 0.99, shared_files: [] },
    { peer_id: "student-3", score: 0.91, shared_files: ["a.py", "b.py"] },
  ],
};

describe("checker report", () => {
  it("parses leniently and ignores unknown fields", () => {
    const r = parseReport(REPORT);
    expect(r?.rubric).toHaveLength(4);
    expect(r?.build).toBeUndefined();
  });

  it("refuses another schema version or a malformed report", () => {
    expect(parseReport({ ...REPORT, schema_version: "2" })).toBeNull();
    expect(parseReport({ status: "ok" })).toBeNull();
    expect(parseReport(null)).toBeNull();
  });

  it("counts rubric rows as pass / fail / needs you", () => {
    expect(checkCounts(parseReport(REPORT)!)).toEqual({ pass: 1, fail: 1, needsHuman: 2 });
  });

  it("keeps regions through a store-and-parse round trip (the analysis stores the parsed report)", () => {
    const once = parseReport({ ...REPORT, similarity: [{ peer_id: "student-3", score: 0.9, shared_files: ["a.py"], regions: [{ file: "a.py", lines: [2, 9], peer_file: "a.py", peer_lines: [4, 11], tokens: 30 }] }] })!;
    const again = parseReport(JSON.parse(JSON.stringify(once)))!;
    expect(similarityHits(again)[0].regions).toEqual([{ file: "a.py", lines: [2, 9], peerFile: "a.py", peerLines: [4, 11], tokens: 30 }]);
  });

  it("maps similarity peers back to students, strongest first, skipping the template", () => {
    expect(similarityHits(parseReport(REPORT)!)).toEqual([
      { studentId: 3, score: 0.91, sharedFiles: ["a.py", "b.py"], regions: [], peerVersion: null },
      { studentId: 12, score: 0.62, sharedFiles: ["random_walker.py"], regions: [], peerVersion: null },
    ]);
    expect(peerStudentId(peerDirName(42))).toBe(42);
    expect(peerStudentId("student-x")).toBeNull();
  });

  it("classifies similarity against per-task thresholds", () => {
    const t = { flag: 0.5, strong: 0.8 };
    expect(similarityLevel(0.49, t)).toBe("none");
    expect(similarityLevel(0.5, t)).toBe("flag");
    expect(similarityLevel(0.8, t)).toBe("strong");
  });
});
