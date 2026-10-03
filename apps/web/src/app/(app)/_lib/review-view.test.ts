import { describe, expect, it } from "vitest";
import { makeCourse, makeStudents } from "@/lib/allocation/testing/synthetic";
import { parseReport } from "@/lib/checker-client/report";
import { memoryDb, testEnv } from "@/test/helpers";
import { NO_SPEC_MESSAGE } from "@/lib/grades/analysis";
import { codeLabel, workspaceAnalysis } from "./review-view";

describe("workspace analysis payload", () => {
  it("peers below the task's flag threshold never reach the client (only how many there were)", () => {
    testEnv();
    const db = memoryDb();
    const course = makeCourse(db, 1);
    const [me, close, below] = makeStudents(db, course.id, 3, 0);
    const report = parseReport({
      schema_version: "1",
      status: "ok",
      checks: [],
      rubric: [],
      similarity: [
        { peer_id: `student-${close.id}`, score: 0.85, shared_files: ["a.py"] },
        { peer_id: `student-${below.id}`, score: 0.6, shared_files: ["b.py"] },
        { peer_id: `student-${me.id}`, score: 1, shared_files: ["a.py"] },
      ],
    })!;
    const view = workspaceAnalysis(db, { state: "done", runId: 1, report, cached: true }, me.id, { flag: 0.7, strong: 0.9 }, null);
    expect(view.similarity.map((s) => [s.studentId, s.level])).toEqual([[close.id, "flag"]]);
    expect(view.similarityBelow).toBe(1);
    const payload = JSON.stringify(view);
    expect(payload).not.toContain(below.fullName);
    expect(payload).not.toContain("b.py");
    expect(payload).not.toContain(String(below.code));
  });

  it("a task without a spec says so, with nothing else in the payload", () => {
    const view = workspaceAnalysis(memoryDb(), { state: "no_spec" }, 1, { flag: 0.7, strong: 0.9 }, null);
    expect(view).toMatchObject({ state: "no_spec", message: NO_SPEC_MESSAGE, checks: [], similarity: [] });
    expect(NO_SPEC_MESSAGE).toBe("No automatic checks for this task yet — review the files and fill the sheet manually.");
  });
});

describe("the review header's student code", () => {
  it("shows a stored code as is, a package code labelled, and keeps 'no code'", () => {
    expect(codeLabel({ code: "900001", codeSource: "moodle" }, "900009")).toBe("900001");
    expect(codeLabel({ code: "900001", codeSource: "package" }, null)).toBe("Code from package: 900001");
    expect(codeLabel({ code: null, codeSource: null }, "900002")).toBe("Code from package: 900002");
    expect(codeLabel({ code: null, codeSource: null }, null)).toBe("no code");
  });
});
