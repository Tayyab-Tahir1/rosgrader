// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RescoreDialog } from "./RescoreDialog";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(cleanup);

const row = (over: Record<string, unknown>) => ({
  gradeId: 1,
  status: "ok",
  oldPoints: 3,
  newPoints: 1,
  delta: -2,
  problems: [],
  studentName: "Synthetic Student A",
  graderName: "Grader Beta",
  fromVersion: 1,
  fromVersionId: 10,
  ...over,
});

describe("RescoreDialog", () => {
  it("previews old/new/Δ per student, skips rows needing a regrade, and applies", async () => {
    const user = userEvent.setup();
    const preview = vi.fn(async () => ({
      preview: {
        taskId: 5,
        taskTitle: "Task 3.1",
        versionId: 11,
        version: 2,
        rows: [row({}), row({ gradeId: 2, studentName: "Synthetic Student B", status: "needs_regrade", newPoints: null, delta: null, problems: ["Answer “Almost” is not an option of “Folder” any more"] })],
      },
    }));
    const apply = vi.fn(async () => ({ applied: 1, changed: 1, skipped: 1 }));
    render(<RescoreDialog versionId={11} version={2} tasks={[{ id: 5, title: "Task 3.1" }]} actions={{ preview, apply } as never} />);
    await user.click(screen.getByTestId("rescore-open"));
    await waitFor(() => expect(screen.getAllByTestId("rescore-row")).toHaveLength(2));
    const [a, b] = screen.getAllByTestId("rescore-row");
    expect(a).toHaveTextContent("Synthetic Student A");
    expect(a).toHaveTextContent("−2");
    expect(within(b).getByText(/Needs regrade/)).toHaveTextContent("Almost");
    expect(screen.getByTestId("rescore-apply")).toHaveTextContent("Apply to 1 grade");
    await user.click(screen.getByTestId("rescore-apply"));
    expect(apply).toHaveBeenCalledWith(11, 5);
    await waitFor(() => expect(screen.getByTestId("rescore-result")).toHaveTextContent("1 changed, 1 need a regrade"));
    expect(preview).toHaveBeenCalledTimes(2);
  });

  it("shows refusals (e.g. archived course) and disables apply when nothing fits", async () => {
    const user = userEvent.setup();
    const preview = vi.fn(async () => ({ error: "Course \"IAS0220 2025\" is archived and read-only" }));
    render(<RescoreDialog versionId={11} version={2} tasks={[{ id: 5, title: "Task 3.1" }]} actions={{ preview, apply: vi.fn() } as never} />);
    await user.click(screen.getByTestId("rescore-open"));
    expect(await screen.findByRole("alert")).toHaveTextContent("archived");
    expect(screen.getByTestId("rescore-apply")).toBeDisabled();
  });
});
