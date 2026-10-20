// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VideoPlayer } from "./VideoPlayer";

const BASE = "/review/3/7";

/** The browser's answer to `canPlayType`, per type. */
function browserPlays(types: Record<string, string>) {
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockImplementation((type: string) => (types[type] ?? "") as CanPlayTypeResult);
}

function statusAnswers(...answers: { state: string; message?: string }[]) {
  const fetchMock = vi.fn(async () => Response.json(answers.length > 1 ? answers.shift() : answers[0]));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const player = () => screen.findByTestId("video-player");

describe("VideoPlayer (S47)", () => {
  it("plays an MP4 straight from the student's file, with a download of the original", async () => {
    browserPlays({ "video/mp4": "maybe" });
    const fetchMock = statusAnswers({ state: "ready" });
    render(<VideoPlayer base={BASE} path="media/run.mp4" version="v9" size={5 * 1024 * 1024} />);
    expect(await player()).toHaveAttribute("src", "/review/3/7/video?path=media%2Frun.mp4&v=v9");
    expect(screen.getByRole("link", { name: "Download media/run.mp4" })).toHaveAttribute("href", "/review/3/7/video?path=media%2Frun.mp4&v=v9");
    expect(screen.getByText("5.0 MB")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for a playable copy when the browser can't play the type, waits while it converts, then plays it", async () => {
    browserPlays({});
    const fetchMock = statusAnswers({ state: "converting" }, { state: "converting" }, { state: "ready" });
    render(<VideoPlayer base={BASE} path="rec.avi" version="v9" size={2048} />);
    expect(await screen.findByText(/Preparing a playable copy/)).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(6100));
    expect(await player()).toHaveAttribute("src", "/review/3/7/video?path=rec.avi&v=v9&as=play");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0]).toEqual(["/review/3/7/video?path=rec.avi&v=v9", { method: "POST" }]);
  });

  it("falls back to the copy when the original fails to decode", async () => {
    browserPlays({ "video/x-matroska": "maybe" });
    statusAnswers({ state: "ready" });
    render(<VideoPlayer base={BASE} path="rec.mkv" version={null} size={2048} />);
    fireEvent.error(await player());
    expect(await player()).toHaveAttribute("src", "/review/3/7/video?path=rec.mkv&as=play");
  });

  it("a converted copy this browser can't decode either ends on the download", async () => {
    browserPlays({});
    statusAnswers({ state: "ready" });
    render(<VideoPlayer base={BASE} path="rec.avi" version="v1" size={2048} />);
    fireEvent.error(await player());
    expect(await screen.findByTestId("video-unplayable")).toHaveTextContent("The converted copy could not be played in this browser");
  });

  it("without a converter it still tries the original, then says it can't play here and offers the download", async () => {
    browserPlays({});
    statusAnswers({ state: "unavailable" });
    render(<VideoPlayer base={BASE} path="rec.wmv" version="v1" size={2048} />);
    const video = await player();
    expect(video).toHaveAttribute("src", "/review/3/7/video?path=rec.wmv&v=v1");
    fireEvent.error(video);
    expect(await screen.findByTestId("video-unplayable")).toHaveTextContent(/install ffmpeg/);
    expect(screen.getByRole("link", { name: "Download rec.wmv" })).toBeInTheDocument();
  });

  it("a conversion that failed for good shows the server's reason", async () => {
    browserPlays({ "video/mp4": "maybe" });
    statusAnswers({ state: "failed", message: "There is no video stream in this file — download it to check what it is." });
    render(<VideoPlayer base={BASE} path="odd.mp4" version="v1" size={2048} />);
    fireEvent.error(await player());
    expect(await screen.findByTestId("video-unplayable")).toHaveTextContent("There is no video stream in this file");
  });
});
