// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_REFRESHES, OUTBOX_REFRESH_MS, OutboxAutoRefresh } from "./OutboxAutoRefresh";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockClear();
  setHidden(false);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("OutboxAutoRefresh", () => {
  it("refreshes every 5 s while active, and not at all when inactive", () => {
    const { rerender } = render(<OutboxAutoRefresh active />);
    act(() => void vi.advanceTimersByTime(3 * OUTBOX_REFRESH_MS));
    expect(refresh).toHaveBeenCalledTimes(3);
    rerender(<OutboxAutoRefresh active={false} />);
    act(() => void vi.advanceTimersByTime(3 * OUTBOX_REFRESH_MS));
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("pauses while the tab is hidden", () => {
    render(<OutboxAutoRefresh active />);
    act(() => setHidden(true));
    act(() => void vi.advanceTimersByTime(4 * OUTBOX_REFRESH_MS));
    expect(refresh).toHaveBeenCalledTimes(0);
  });

  it("a queue that refills after the cap starts fresh, without the Refresh notice", () => {
    const { rerender } = render(<OutboxAutoRefresh active />);
    act(() => void vi.advanceTimersByTime((MAX_REFRESHES + 1) * OUTBOX_REFRESH_MS));
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
    rerender(<OutboxAutoRefresh active={false} />);
    rerender(<OutboxAutoRefresh active />);
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    act(() => void vi.advanceTimersByTime(OUTBOX_REFRESH_MS));
    expect(refresh).toHaveBeenCalledTimes(MAX_REFRESHES + 1);
  });

  it("gives up after the cap and offers a Refresh button that starts it again", () => {
    render(<OutboxAutoRefresh active />);
    act(() => void vi.advanceTimersByTime((MAX_REFRESHES + 5) * OUTBOX_REFRESH_MS));
    expect(refresh).toHaveBeenCalledTimes(MAX_REFRESHES);
    const button = screen.getByRole("button", { name: "Refresh" });
    fireEvent.click(button);
    expect(refresh).toHaveBeenCalledTimes(MAX_REFRESHES + 1);
    act(() => void vi.advanceTimersByTime(OUTBOX_REFRESH_MS));
    expect(refresh).toHaveBeenCalledTimes(MAX_REFRESHES + 2);
  });
});
