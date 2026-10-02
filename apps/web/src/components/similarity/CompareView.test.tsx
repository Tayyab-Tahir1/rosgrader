// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WsSimilarity } from "@/components/workspace/types";
import { CompareView } from "./CompareView";

const peer = (studentId: number, name: string, score: number): WsSimilarity => ({ studentId, name, code: null, score, level: "flag", sharedFiles: ["node.py"], regions: [], stale: false });
const CANDIDATES = [peer(2, "Student 02", 0.9), peer(3, "Student 03", 0.8)];

function copies(ids: number[], path = "pkg/util.py") {
  return {
    mine: { path: "pkg/node.py", text: "a\nb\nc\nd\ne" },
    peers: ids.map((id) => ({
      studentId: id,
      name: `Student 0${id}`,
      code: null,
      score: 0.9,
      level: "flag",
      entryPath: path,
      text: "x\ny",
      regions: [{ lines: [1, 2], peerLines: [1, 2], tokens: 40 }],
      options: ["pkg/node.py", "pkg/util.py"],
    })),
    files: ["pkg/node.py"],
    skipped: [],
  };
}

describe("CompareView requests", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("cancels the request that is still running when another comparison is asked for", async () => {
    const signals: AbortSignal[] = [];
    fetchMock.mockImplementation((_url: string, init: RequestInit) => {
      signals.push(init.signal as AbortSignal);
      return new Promise(() => {}); // never answers
    });
    render(<CompareView base="/review/1/1" candidates={CANDIDATES} initial={{ peers: [2, 3], file: "node.py" }} />);
    await waitFor(() => expect(signals).toHaveLength(1));
    fireEvent.click(screen.getAllByTestId("compare-peer-toggle")[1]);
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
  });

  it("aborts the request when the view goes away", async () => {
    const signals: AbortSignal[] = [];
    fetchMock.mockImplementation((_url: string, init: RequestInit) => {
      signals.push(init.signal as AbortSignal);
      return new Promise(() => {});
    });
    const { unmount } = render(<CompareView base="/review/1/1" candidates={CANDIDATES} initial={{ peers: [2], file: "node.py" }} />);
    await waitFor(() => expect(signals).toHaveLength(1));
    unmount();
    expect(signals[0].aborted).toBe(true);
  });

  it("sends the line hint, and a peer-file choice, with the request", async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(copies([2])), { status: 200 }));
    render(<CompareView base="/review/1/1" candidates={CANDIDATES} initial={{ peers: [2], file: "node.py", line: 4 }} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/review/1/1/peer?peers=2&file=node.py&line=4");
    const select = await screen.findByTestId("compare-peer-file");
    expect(Array.from((select as HTMLSelectElement).options).map((o) => o.value)).toEqual(["pkg/node.py", "pkg/util.py"]);
    fireEvent.change(select, { target: { value: "pkg/node.py" } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1][0]).toBe(`/review/1/1/peer?peers=2&file=node.py&line=4&pf=${encodeURIComponent("2:pkg/node.py")}`);
  });

  it("says why a resubmitted peer cannot be compared", async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: "Peer resubmitted — re-analyse to compare" }), { status: 400 }));
    render(<CompareView base="/review/1/1" candidates={CANDIDATES} initial={{ peers: [2], file: "node.py" }} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Peer resubmitted — re-analyse to compare");
  });
});
