// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MeetingForm } from "./MeetingForm";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
beforeEach(() => {
  fetchMock.mockReset();
  refresh.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const tasks = [{ id: 7, title: "Task 2" }];
const form = (over: Partial<Parameters<typeof MeetingForm>[0]> = {}) => {
  const onDone = vi.fn();
  render(<MeetingForm studentId={3} studentName="Student One" tasks={tasks} today="2026-10-13" onDone={onDone} {...over} />);
  return { onDone };
};
const sent = () => fetchMock.mock.calls[0][1].body as FormData;

describe("MeetingForm", () => {
  it("asks for the 0–10 rating only when the student attended, and clears it on Absent", () => {
    form();
    expect(screen.queryByTestId("score-field")).toBeNull();
    fireEvent.click(screen.getByLabelText("Attended"));
    expect(screen.getByText("How would you rate the student this week?")).toBeInTheDocument();
    expect(screen.getByText(/0 = no progress or not prepared · 5 = on track · 10 = excellent/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Score 8 of 10"));
    expect(screen.getByLabelText("Score 8 of 10")).toBeChecked();
    fireEvent.click(screen.getByLabelText("Absent"));
    expect(screen.queryByTestId("score-field")).toBeNull();
    fireEvent.click(screen.getByLabelText("Attended"));
    expect(screen.getByLabelText("Score 8 of 10")).not.toBeChecked();
  });

  it("needs Attended or Absent before saving", async () => {
    form();
    fireEvent.submit(screen.getByTestId("meeting-form"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose Attended or Absent.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("adds and removes comment boxes and posts each one with the rest of the form", async () => {
    fetchMock.mockResolvedValue(Response.json({ ok: true }, { status: 201 }));
    const { onDone } = form();
    fireEvent.change(screen.getByLabelText("Task"), { target: { value: "7" } });
    fireEvent.click(screen.getByLabelText("Attended"));
    fireEvent.click(screen.getByLabelText("Score 6 of 10"));
    fireEvent.change(screen.getByLabelText("Comment 1"), { target: { value: "First" } });
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    fireEvent.change(screen.getByLabelText("Comment 2"), { target: { value: "Drop me" } });
    fireEvent.change(screen.getByLabelText("Comment 3"), { target: { value: "Third" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove comment 2" }));
    fireEvent.submit(screen.getByTestId("meeting-form"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("Meeting saved."));
    expect(fetchMock.mock.calls[0][0]).toBe("/meetings/3/entries");
    expect(Object.fromEntries([...sent().entries()].filter(([k]) => k !== "note"))).toEqual({ meetingDate: "2026-10-13", taskId: "7", attended: "yes", score: "6" });
    expect(sent().getAll("note")).toEqual(["First", "Third"]);
    expect(refresh).toHaveBeenCalled();
  });

  it("refuses a file that is not an image or PDF, or larger than 10 MB, before upload", () => {
    form();
    const input = screen.getByTestId("meeting-file-input");
    fireEvent.change(input, { target: { files: [new File(["x"], "notes.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })] } });
    expect(screen.getByRole("alert")).toHaveTextContent("notes.docx is not a PNG, JPEG, WebP image or a PDF.");
    const big = new File(["x"], "scan.pdf", { type: "application/pdf" });
    Object.defineProperty(big, "size", { value: 10 * 1024 * 1024 + 1 });
    fireEvent.change(input, { target: { files: [big] } });
    expect(screen.getByRole("alert")).toHaveTextContent("scan.pdf is larger than 10 MB.");
    fireEvent.change(input, { target: { files: [new File(["%PDF-"], "ok.pdf", { type: "application/pdf" })] } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("ok.pdf")).toBeInTheDocument();
  });

  it("edits a meeting: posts to its route with the files to remove, and shows the server's refusal", async () => {
    fetchMock.mockResolvedValue(Response.json({ error: "The meeting date can't be in the future" }, { status: 400 }));
    form({
      initial: { id: 9, meetingDate: "2026-10-12", taskId: null, attended: false, score: null, notes: ["Was ill."], files: [{ id: 4, name: "note.pdf", mime: "application/pdf", bytes: 2048 }] },
    });
    expect(screen.getByLabelText("Comment 1")).toHaveValue("Was ill.");
    fireEvent.click(screen.getByRole("button", { name: "Remove note.pdf" }));
    fireEvent.submit(screen.getByTestId("meeting-form"));
    expect(await screen.findByRole("alert")).toHaveTextContent("The meeting date can't be in the future");
    expect(fetchMock.mock.calls[0][0]).toBe("/meetings/3/entries/9");
    expect(sent().getAll("removeFile")).toEqual(["4"]);
    expect(sent().get("attended")).toBe("no");
    expect(sent().get("score")).toBe("");
  });
});
