import { describe, expect, it } from "vitest";
import { parseReport, similarityHits } from "./report";
import { adjacentSection, anchorsOf, bestFile, copyCountsByPath, firstMatch, invertAnchors, mapLine, type MatchedRegion, peersForFile, sameFile, sectionsForFile } from "./regions";

const region = (file: string, lines: [number, number], peerFile = file, peerLines: [number, number] = lines): MatchedRegion => ({ file, lines, peerFile, peerLines, tokens: 40 });

describe("report regions", () => {
  const report = {
    schema_version: "1",
    status: "ok",
    task_id: "task-2",
    similarity: [
      { peer_id: "student-3", score: 0.9, shared_files: ["a.py"], regions: [{ file: "pkg/a.py", lines: [4, 12], peer_file: "src/a.py", peer_lines: [2, 10], tokens: 55 }] },
      { peer_id: "student-4", score: 0.7, shared_files: ["a.py"] },
      { peer_id: "student-5", score: 0.6, shared_files: [], regions: [{ file: "x.py", lines: [0, 3], peer_file: "x.py", peer_lines: [1, 3], tokens: 9 }, { file: "ok.py" }] },
    ],
  };

  it("maps regions onto hits; a report without regions yields none", () => {
    const hits = similarityHits(parseReport(report)!);
    expect(hits.find((h) => h.studentId === 3)?.regions).toEqual([{ file: "pkg/a.py", lines: [4, 12], peerFile: "src/a.py", peerLines: [2, 10], tokens: 55 }]);
    expect(hits.find((h) => h.studentId === 4)?.regions).toEqual([]);
  });

  it("drops malformed ranges instead of failing the report", () => {
    const hit = similarityHits(parseReport(report)!).find((h) => h.studentId === 5)!;
    expect(hit.regions).toEqual([]);
  });
});

describe("copied sections", () => {
  it("matches checker paths to tree paths by suffix, never by a partial name", () => {
    expect(sameFile("pkg/a.py", "a.py")).toBe(true);
    expect(sameFile("a.py", "pkg/a.py")).toBe(true);
    expect(sameFile("pkg/a.py", "pkg/a.py")).toBe(true);
    expect(sameFile("pkg/data.py", "a.py")).toBe(false);
    expect(sameFile("pkg/a.py", "other/a.py")).toBe(false);
  });

  it("merges overlapping lines of several peers into one section listing each peer", () => {
    const sections = sectionsForFile(
      [
        { studentId: 7, regions: [region("pkg/a.py", [10, 20], "a.py", [3, 13])] },
        { studentId: 12, regions: [region("pkg/a.py", [15, 25], "pkg/a.py", [40, 50]), region("pkg/b.py", [1, 9])] },
      ],
      "pkg/a.py",
    );
    expect(sections).toEqual([
      {
        start: 10,
        end: 25,
        peers: [
          { studentId: 7, peerFile: "a.py", peerLines: [3, 13] },
          { studentId: 12, peerFile: "pkg/a.py", peerLines: [40, 50] },
        ],
      },
    ]);
  });

  it("keeps disjoint ranges apart, sorted by line, and ignores other files", () => {
    const sections = sectionsForFile(
      [
        { studentId: 7, regions: [region("a.py", [30, 40]), region("a.py", [2, 6]), region("b.py", [1, 99])] },
        { studentId: 8, regions: [region("a.py", [50, 55])] },
      ],
      "a.py",
    );
    expect(sections.map((s) => [s.start, s.end, s.peers.map((p) => p.studentId)])).toEqual([
      [2, 6, [7]],
      [30, 40, [7]],
      [50, 55, [8]],
    ]);
  });

  it("lists and counts the distinct peers per file, by region or by shared file name", () => {
    const peers = [
      { studentId: 7, sharedFiles: ["a.py"], regions: [region("pkg/a.py", [1, 5]), region("pkg/a.py", [9, 12])] },
      { studentId: 8, sharedFiles: [], regions: [region("pkg/a.py", [1, 5]), region("pkg/b.py", [1, 5])] },
      { studentId: 9, sharedFiles: ["c.py"], regions: [] }, // an older report: no regions, shared names only
    ];
    expect(peersForFile(peers, "pkg/a.py")).toEqual([7, 8]);
    expect(peersForFile(peers, "pkg/c.py")).toEqual([9]);
    expect(peersForFile(peers, "pkg/d.py")).toEqual([]);
    expect(Object.fromEntries(copyCountsByPath(peers, ["pkg/a.py", "pkg/b.py", "pkg/c.py", "pkg/d.py"]))).toEqual({ "pkg/a.py": 2, "pkg/b.py": 1, "pkg/c.py": 1 });
  });

  it("finds the file with the most matched tokens, and the first match in tree order", () => {
    const big = { ...region("pkg/b.py", [1, 50]), tokens: 300 };
    const peers = [{ studentId: 7, sharedFiles: ["a.py"], regions: [region("pkg/a.py", [20, 25]), region("pkg/a.py", [3, 8]), big] }];
    expect(bestFile(peers)).toBe("pkg/b.py");
    expect(bestFile([{ studentId: 1, sharedFiles: ["only.py"], regions: [] }])).toBe("only.py");
    expect(bestFile([])).toBeNull();
    expect(firstMatch(peers, ["pkg/a.py", "pkg/b.py"])).toEqual({ file: "pkg/a.py", line: 3 });
    expect(firstMatch(peers, ["pkg/b.py", "pkg/a.py"])).toEqual({ file: "pkg/b.py", line: 1 });
    expect(firstMatch([{ studentId: 1, sharedFiles: ["only.py"], regions: [] }], ["x/only.py"])).toEqual({ file: "x/only.py", line: null });
    expect(firstMatch(peers, ["pkg/z.py"])).toBeNull();
  });

  it("steps to the next and previous section, wrapping around", () => {
    const sections = [
      { start: 2, end: 6, peers: [] },
      { start: 30, end: 40, peers: [] },
      { start: 50, end: 55, peers: [] },
    ];
    expect(adjacentSection(sections, 1, 1)?.start).toBe(2);
    expect(adjacentSection(sections, 2, 1)?.start).toBe(30);
    expect(adjacentSection(sections, 35, 1)?.start).toBe(50);
    expect(adjacentSection(sections, 52, 1)?.start).toBe(2);
    expect(adjacentSection(sections, 30, -1)?.start).toBe(2);
    expect(adjacentSection(sections, 2, -1)?.start).toBe(50);
    expect(adjacentSection(sections, null, 1)?.start).toBe(2);
    expect(adjacentSection(sections, null, -1)?.start).toBe(50);
    expect(adjacentSection([], 3, 1)).toBeNull();
  });
});

describe("scroll anchors", () => {
  const regions = [region("a.py", [10, 20], "a.py", [30, 40]), region("a.py", [50, 60], "a.py", [80, 90])];

  it("anchors on the start and end of every matched range, strictly increasing on both sides", () => {
    expect(anchorsOf(regions)).toEqual([[10, 30], [20, 40], [50, 80], [60, 90]]);
    // crossing (re-ordered) ranges cannot be mapped monotonically: the later one is dropped
    expect(anchorsOf([...regions, region("a.py", [70, 75], "a.py", [1, 5])])).toEqual([[10, 30], [20, 40], [50, 80], [60, 90]]);
  });

  it("maps lines inside a range one to one and between ranges by interpolation", () => {
    const anchors = anchorsOf(regions);
    expect(mapLine(anchors, 15)).toBe(35);
    expect(mapLine(anchors, 35)).toBe(60); // halfway between 20→40 and 50→80
    expect(mapLine(anchors, 5)).toBe(25); // before the first anchor: same offset
    expect(mapLine(anchors, 100)).toBe(130); // after the last anchor: same offset
    expect(mapLine([], 7)).toBe(7);
  });

  it("maps back with inverted anchors", () => {
    const anchors = anchorsOf(regions);
    expect(mapLine(invertAnchors(anchors), 35)).toBe(15);
    expect(mapLine(invertAnchors(anchors), mapLine(anchors, 42))).toBeCloseTo(42);
  });
});
