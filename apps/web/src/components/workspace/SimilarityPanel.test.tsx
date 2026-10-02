// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SimilarityPanel } from "./SimilarityPanel";
import type { WsSimilarity } from "./types";

const hit = (studentId: number, name: string, stale: boolean): WsSimilarity => ({
  studentId,
  name,
  code: null,
  score: 0.9,
  level: "flag",
  sharedFiles: ["node.py"],
  regions: [],
  stale,
});

describe("SimilarityPanel", () => {
  it("offers only the files a peer's regions name when it has regions (a shared file without one would be refused)", () => {
    const withRegions: WsSimilarity = { ...hit(5, "Student 05", false), sharedFiles: ["node.py", "launch.py"], regions: [{ file: "pkg/node.py", lines: [1, 3], peerFile: "pkg/node.py", peerLines: [1, 3], tokens: 30 }] };
    render(<SimilarityPanel base="/review/1/2" hits={[withRegions]} below={0} entries={[]} />);
    const labels = screen.getAllByRole("button").map((b) => b.textContent?.trim());
    expect(labels).toEqual(["node.py"]);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("marks a peer who resubmitted and disables their compare buttons", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<SimilarityPanel base="/review/1/2" hits={[hit(3, "Student 03", true), hit(4, "Student 04", false)]} below={0} entries={[]} />);

    const rows = screen.getAllByTestId("similar-student");
    expect(rows[0].textContent).toContain("Peer resubmitted — re-analyse");
    const stale = rows[0].querySelector("button") as HTMLButtonElement;
    expect(stale.disabled).toBe(true);
    fireEvent.click(stale);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rows[1].textContent).not.toContain("resubmitted");
    const fresh = rows[1].querySelector("button") as HTMLButtonElement;
    expect(fresh.disabled).toBe(false);

    fireEvent.click(fresh);
    expect(fetchMock).toHaveBeenCalled(); // the fresh peer still opens
  });
});
