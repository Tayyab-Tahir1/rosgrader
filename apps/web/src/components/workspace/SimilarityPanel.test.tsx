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
