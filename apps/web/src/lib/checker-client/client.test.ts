import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { autoAnswersFor, normKey, preselected } from "./auto-answers";
import { CheckerClient, CheckerError } from "./client";
import { preparePeers } from "./peers";
import { parseReport } from "./report";

const REPORT = {
  schema_version: "1",
  status: "ok",
  task_id: "task-2",
  checks: [
    { id: "rate", title: "/velocity at 2 Hz", status: "fail", summary: "Timer period 1.0 s → 1 Hz", evidence: [{ path: "pkg/random_walker.py", line: 18, excerpt: "create_timer(1.0" }] },
    { id: "topic", title: "Publishes /velocity", status: "pass", summary: "", evidence: [] },
  ],
  rubric: [
    { item_title: "Criterion 2", row: "2 Hz", row_key: "Criterion 2  [2 Hz]", row_key_norm: "Criterion 2 [2 Hz]", answer: "No", confidence: 0.85, basis: "auto", check_ids: ["rate"], explanation: "" },
    { item_title: "Criterion 2", row: "topic", row_key: "Criterion 2 [topic]", row_key_norm: "Criterion 2 [topic]", answer: "Yes", confidence: 0.4, basis: "needs_human", check_ids: ["topic"], explanation: "Topic comes from a parameter" },
    { item_title: "Criterion 3", row: null, row_key: "Criterion 3", row_key_norm: "Criterion 3", answer: "Maybe", confidence: 0.9, basis: "auto", check_ids: [], explanation: "" },
    { item_title: "Gone", row: null, row_key: "Gone", row_key_norm: "Gone", answer: "Yes", confidence: 0.9, basis: "auto", check_ids: [], explanation: "" },
  ],
  similarity: [],
};

const units = [
  { key: "Criterion 2  [2 Hz]", keyNorm: "Criterion 2 [2 Hz]", options: ["Yes", "No"] },
  { key: "Criterion 2 [topic]", keyNorm: "Criterion 2 [topic]", options: ["Yes", "No"] },
  { key: "Criterion 3", keyNorm: "Criterion 3", options: ["Yes", "No"] },
];

describe("report → sheet suggestions", () => {
  it("matches on keyNorm, keeps evidence, drops answers that are not options, reports unmatched rows", () => {
    const { byKey, unmatched } = autoAnswersFor(parseReport(REPORT)!, units);
    expect(byKey["Criterion 2  [2 Hz]"]).toEqual({
      answer: "No",
      confidence: 0.85,
      basis: "auto",
      evidence: "Timer period 1.0 s → 1 Hz — pkg/random_walker.py:18",
    });
    expect(byKey["Criterion 2 [topic]"]).toMatchObject({ basis: "needs_human", confidence: 0.4, hint: "Topic comes from a parameter" });
    expect(byKey["Criterion 3"]).toEqual({ confidence: 0.9, basis: "auto" });
    expect(unmatched).toEqual(["Gone"]);
    expect(Object.getPrototypeOf(byKey)).toBe(Object.prototype);
  });

  it("titles like __proto__ stay plain own keys", () => {
    const r = parseReport({ ...REPORT, rubric: [{ ...REPORT.rubric[0], row_key: "__proto__", row_key_norm: "__proto__" }] })!;
    const { byKey } = autoAnswersFor(r, [{ key: "__proto__", keyNorm: "__proto__", options: ["Yes", "No"] }]);
    expect(Object.hasOwn(byKey, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(byKey)).toBe(Object.prototype);
  });

  it("stores as 'auto said' only what the sheet pre-selects (never low-confidence needs-human rows)", () => {
    const { byKey } = autoAnswersFor(parseReport(REPORT)!, units);
    expect(preselected(byKey)).toEqual({ "Criterion 2  [2 Hz]": "No" });
    expect(normKey("  a \n b  ")).toBe("a b");
  });
});

describe("checker client", () => {
  it("posts the request and parses the report", async () => {
    let body: unknown;
    const client = new CheckerClient({
      baseUrl: "http://checker.test/",
      fetch: async (url, init) => {
        expect(url).toBe("http://checker.test/analyse");
        body = JSON.parse(String(init?.body));
        return new Response(JSON.stringify(REPORT), { status: 200 });
      },
    });
    const r = await client.analyse({ taskId: "task-2", submissionPath: "/data/s.zip", peerPaths: ["/data/p.zip"] });
    expect(r.rubric).toHaveLength(4);
    expect(body).toEqual({ task_id: "task-2", submission_path: "/data/s.zip", peer_paths: ["/data/p.zip"], build: false });
  });

  it("records which version of each peer the analysis compared against (peer files are named student-<id>.<version>.<ext>)", async () => {
    const client = new CheckerClient({ baseUrl: "http://c", fetch: async () => new Response(JSON.stringify(REPORT), { status: 200 }) });
    const r = await client.analyse({
      taskId: "task-2",
      submissionPath: "/data/s.zip",
      peerPaths: ["/data/peers/2/student-5.abc123_1.zip", "/data/peers/2/_template.zip", "/data/peers/2/student-9.v0.tar.gz"],
    });
    expect(r.peer_versions).toEqual({ "student-5": "abc123_1", "student-9": "v0" });
    // and the stored report keeps them through the next parse
    expect(parseReport(JSON.parse(JSON.stringify(r)))?.peer_versions).toEqual({ "student-5": "abc123_1", "student-9": "v0" });
    expect(parseReport(REPORT)?.peer_versions).toEqual({});
  });

  it("turns refusals, garbage and network errors into CheckerError", async () => {
    const answer = (res: Response | Error) =>
      new CheckerClient({ baseUrl: "http://c", fetch: async () => (res instanceof Error ? Promise.reject(res) : res) }).analyse({ taskId: "t", submissionPath: "x", peerPaths: [] });
    await expect(answer(new Response(JSON.stringify({ detail: "path outside data root" }), { status: 400 }))).rejects.toThrow(/outside data root/);
    await expect(answer(new Response("<html>", { status: 200 }))).rejects.toThrow(CheckerError);
    await expect(answer(new Response(JSON.stringify({ ...REPORT, schema_version: "2" }), { status: 200 }))).rejects.toThrow(/contract/);
    await expect(answer(new Error("ECONNREFUSED"))).rejects.toThrow(/not reachable/);
  });
});

describe("peer files", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("exposes peers as student-<id>.<version>.<ext>, replacing older versions", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "rg-peers-"));
    dirs.push(root);
    const f = path.join(root, "ias0220_900001.zip");
    writeFileSync(f, "zip");
    const [first] = await preparePeers(root, 7, [{ studentId: 12, version: "abc", file: f }]);
    expect(path.basename(first)).toBe("student-12.abc.zip");
    expect(statSync(first).size).toBe(3);
    await preparePeers(root, 7, [{ studentId: 12, version: "def", file: f }]);
    expect(readdirSync(path.join(root, "peers", "7"))).toEqual(["student-12.def.zip"]);
  });
});
