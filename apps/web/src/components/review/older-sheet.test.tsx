// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApproveAllDialog } from "./ApproveAllDialog";
import { ReviewActions } from "./ReviewActions";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
afterEach(() => {
  cleanup();
  push.mockReset();
});

const expected = { final: 7, feedbackHash: "h" };

function actions(olderSheet: { graded: number; current: number } | null) {
  const approve = vi.fn(async () => ({ ok: true as const }));
  const returnToGrader = vi.fn(async () => ({ ok: true as const }));
  render(
    <ReviewActions
      gradeId={3}
      studentName="Synthetic Student A"
      approvable
      returnable
      expected={expected}
      nextHref={null}
      listHref="/admin/review"
      approve={approve}
      returnToGrader={returnToGrader}
      olderSheet={olderSheet}
    />,
  );
  return { approve, returnToGrader };
}

describe("ReviewActions on a grade made with an older sheet (S51)", () => {
  it("Approve on v1 keeps the grade on v1", async () => {
    const { approve } = actions({ graded: 1, current: 2 });
    await userEvent.setup().click(screen.getByTestId("approve-button"));
    expect(screen.getByTestId("approve-button")).toHaveTextContent("Approve on v1");
    await waitFor(() => expect(approve).toHaveBeenCalledWith(3, 7, "h", true));
  });

  it("Return… offers a regrade with v2 (on by default, note optional); unticked it is a plain return", async () => {
    const user = userEvent.setup();
    const { returnToGrader } = actions({ graded: 1, current: 2 });
    await user.click(screen.getByTestId("return-button"));
    expect(screen.getByTestId("return-regrade")).toHaveTextContent("Regrade with the current sheet (v2)");
    expect(screen.getByTestId("confirm-return")).toHaveTextContent("Return for a regrade");
    await user.click(screen.getByTestId("confirm-return"));
    await waitFor(() => expect(returnToGrader).toHaveBeenCalledWith(3, "", true));
    await user.click(screen.getByTestId("return-button"));
    await user.click(screen.getByRole("checkbox"));
    expect(screen.getByTestId("confirm-return")).toBeDisabled();
    await user.type(screen.getByLabelText("Note for the grader"), "Check the timer.");
    await user.click(screen.getByTestId("confirm-return"));
    await waitFor(() => expect(returnToGrader).toHaveBeenLastCalledWith(3, "Check the timer.", false));
  });

  it("a grade on the current sheet looks as before", async () => {
    const user = userEvent.setup();
    const { approve } = actions(null);
    expect(screen.getByTestId("approve-button")).toHaveTextContent(/^Approve/);
    expect(screen.getByTestId("approve-button")).not.toHaveTextContent("on v");
    await user.click(screen.getByTestId("approve-button"));
    await waitFor(() => expect(approve).toHaveBeenCalledWith(3, 7, "h", false));
    await user.click(screen.getByTestId("return-button"));
    expect(screen.queryByTestId("return-regrade")).toBeNull();
  });
});

describe("ApproveAllDialog with grades held for an older sheet (S51)", () => {
  it("ticking the option adds them to the approved list and sends acceptOlderSheet", async () => {
    const user = userEvent.setup();
    const action = vi.fn(async () => ({ ok: true as const }));
    const view = {
      taskId: 9,
      taskTitle: "Task 2",
      shown: [{ gradeId: 1, final: 5, feedbackHash: "a" }],
      held: [
        { name: "Synthetic Student B", code: "900002", reasons: ["graded with sheet v1 (the task uses v2)"], olderSheetOnly: true },
        { name: "Synthetic Student C", code: "900003", reasons: ["high similarity"], olderSheetOnly: false },
      ],
      olderSheet: [{ gradeId: 2, final: 6, feedbackHash: "b" }],
    };
    render(<ApproveAllDialog view={view} action={action} />);
    await user.click(screen.getByTestId("approve-all-open"));
    expect(screen.getByTestId("approve-all-count")).toHaveTextContent("1 submitted grade will be approved.");
    expect(screen.getByTestId("approve-all-held")).toHaveTextContent("2 will not be approved");
    await user.click(screen.getByRole("checkbox"));
    expect(screen.getByTestId("approve-all-count")).toHaveTextContent("2 submitted grades will be approved.");
    expect(screen.getByTestId("approve-all-held")).toHaveTextContent("1 will not be approved");
    await user.click(screen.getByTestId("approve-all-confirm"));
    await waitFor(() => expect(action).toHaveBeenCalledWith(9, [view.shown[0], view.olderSheet[0]], true));
  });
});
