// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PastGradingPanel } from "./PastGradingPanel";

afterEach(cleanup);

const base = { taskId: 3, readOnly: false, linked: true, serviceAccount: true, stored: 4, syncNow: vi.fn(async () => ({})) };

describe("Task settings → Past grading", () => {
  it("without a service account it says to connect Google, names the runbook and the upload fallback", () => {
    render(<PastGradingPanel {...base} serviceAccount={false} status={null} />);
    expect(screen.getByTestId("past-grading")).toHaveTextContent("Connect Google to read past grading");
    expect(screen.getByTestId("past-grading")).toHaveTextContent("docs/runbooks/google-service-account.md");
    expect(screen.getByTestId("past-grading")).toHaveTextContent("Admin → Import/Export");
  });

  it("shows a failed sync like a broken link, and lists unmatched rows as text", () => {
    render(
      <PastGradingPanel
        {...base}
        status={{
          lastRun: "10 Sep 03:00",
          lastSuccess: "9 Sep 03:00",
          ok: false,
          error: "The sheet is not shared with the service account (HTTP 403).",
          counts: null,
          unmatched: [{ row: 6, reason: "grader", text: "<img src=x onerror=alert(1)>" }],
        }}
      />,
    );
    expect(screen.getByTestId("past-grading-failure")).toHaveTextContent("Sync failed (10 Sep 03:00): The sheet is not shared with the service account (HTTP 403).");
    expect(screen.getByText(/onerror=alert/)).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
  });

  it("Sync now is off without a linked sheet or on an archived course", () => {
    const { rerender } = render(<PastGradingPanel {...base} linked={false} status={null} />);
    expect(screen.getByRole("button", { name: /Sync now/ })).toBeDisabled();
    rerender(<PastGradingPanel {...base} readOnly status={null} />);
    expect(screen.getByRole("button", { name: /Sync now/ })).toBeDisabled();
    rerender(<PastGradingPanel {...base} status={null} />);
    expect(screen.getByRole("button", { name: /Sync now/ })).toBeEnabled();
  });
});
