// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Rubric } from "@/lib/rubrics/model";
import { WordingClient } from "./WordingClient";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(cleanup);

const rubric: Rubric = {
  id: "1",
  title: "Task 2 sheet",
  description: "",
  version: 1,
  status: "frozen",
  source: "native",
  sections: [
    {
      id: "s1",
      title: "Code",
      items: [
        { id: "q1", type: "single_choice", title: "Timer perod", key: "Timer perod", keyNorm: "Timer perod", required: true, options: [{ id: "o1", label: "Yse", points: 1 }, { id: "o2", label: "No", points: 0 }] },
        { id: "q2", type: "dropdown", title: "Grader", key: "Grader", keyNorm: "Grader", required: true, role: "grader_code", options: [{ id: "g1", label: "900001", points: 0 }] },
      ],
    },
  ],
};

describe("WordingClient", () => {
  it("edits text only, shows what it was, keeps identity lists locked, and saves the whole sheet", async () => {
    const user = userEvent.setup();
    const save = vi.fn(async () => ({ ok: "Saved 2 wording fixes." }));
    render(<WordingClient versionId={11} openedAt="2026-11-03T10:00:00.000Z" content={rubric} graded={3} backHref="/admin/rubrics/1/edit?v=11" save={save} />);
    expect(screen.getByTestId("wording-save")).toBeDisabled();
    const question = screen.getByDisplayValue("Timer perod");
    await user.clear(question);
    await user.type(question, "Timer period");
    const option = screen.getByDisplayValue("Yse");
    await user.clear(option);
    await user.type(option, "Yes");
    expect(screen.getAllByText(/^was:/)).toHaveLength(2);
    expect(screen.getByDisplayValue("900001")).toBeDisabled();
    expect(screen.getByText(/3 grades use this version/)).toBeInTheDocument();
    await user.click(screen.getByTestId("wording-save"));
    await waitFor(() => expect(screen.getByTestId("wording-result")).toHaveTextContent("Saved 2 wording fixes."));
    const [, openedAt, sent] = save.mock.calls[0] as unknown as [number, string, Rubric];
    expect(openedAt).toBe("2026-11-03T10:00:00.000Z");
    expect(sent.sections[0].items[0]).toMatchObject({ title: "Timer period", key: "Timer perod", options: [{ label: "Yes", points: 1 }, { label: "No" }] });
  });
});
