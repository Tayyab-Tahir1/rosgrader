// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PastGradingPanel } from "./PastGradingPanel";

afterEach(cleanup);

const base = { taskId: 3, readOnly: false, linked: true, serviceAccount: true, stored: 4, syncNow: vi.fn(async () => ({})), clear: vi.fn(async () => ({})), taskTitle: "Task 1" };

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
          unmatched: [
            { key: "a", row: 6, reason: "grader", text: "<img src=x onerror=alert(1)>" },
            { key: "b", row: 6, reason: "code_only", text: "x@example.test — grader code of Grader Bravo (matched by code only — confirm)" },
            { key: "c", row: 7, reason: "code_no_email", text: "matched Grader Charlie by grader code (no email)" },
          ],
        }}
      />,
    );
    expect(screen.getByTestId("past-grading-failure")).toHaveTextContent("Sync failed (10 Sep 03:00): The sheet is not shared with the service account (HTTP 403).");
    expect(screen.getByText(/onerror=alert/)).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText(/matched by code only — confirm/)).toHaveTextContent("kept under the sheet's email, not attributed");
    expect(screen.getByText(/by grader code \(no email\)/)).toHaveTextContent("attributed; check it is right");
  });

  it("Clear asks for the task's title, and only when something is stored", () => {
    const { rerender } = render(<PastGradingPanel {...base} status={null} />);
    expect(screen.getByLabelText("Type Task 1 to confirm")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Clear imported gradings/ })).toBeEnabled();
    rerender(<PastGradingPanel {...base} stored={0} status={null} />);
    expect(screen.queryByTestId("clear-past-grading")).toBeNull();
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
