// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MeetingMark } from "@/lib/meetings/mark-view";
import { type PublishRowView, PublishTable } from "./PublishTable";

afterEach(cleanup);

const met: MeetingMark = { attended: true, score: 8, taName: "Anna Tamm", date: "2026-10-12", count: 1 };
const row = (studentId: number, name: string, over: Partial<PublishRowView> = {}): PublishRowView => ({
  studentId,
  name,
  code: null,
  score: "8",
  rawScore: 8,
  maxGrade: 10,
  feedback: "",
  chip: { status: "pass", label: "Ready" },
  detail: null,
  lastError: null,
  lastPublished: null,
  graderName: "Grader Alpha",
  meeting: met,
  sendable: true,
  flagged: false,
  ...over,
});
const rows = [
  row(1, "Ada"),
  row(2, "Ben", { meeting: null, flagged: true }),
  row(3, "Cy", { chip: { status: "graded", label: "Published" }, sendable: false }),
  row(4, "Dee", { chip: { status: "fail", label: "Held: no TA meeting" }, sendable: false, flagged: true, meeting: { ...met, attended: false, score: null } }),
];
const table = (canApply = true) => render(<PublishTable taskId={9} rows={rows} mode="dry_run" adjust={false} workflow={false} canApply={canApply} action={vi.fn(async () => ({}))} />);
const sent = () => [...document.querySelectorAll<HTMLInputElement>('input[name="studentIds"]')].map((i) => Number(i.value));
const box = (name: string) => screen.getByRole("checkbox", { name: `Publish ${name}` }) as HTMLInputElement;

describe("PublishTable", () => {
  it("starts with every sendable student selected and sends exactly the ticked ones", () => {
    table();
    expect(sent()).toEqual([1, 2]);
    expect(screen.getByTestId("publish-dry-run")).toHaveTextContent("Dry run (2)");
    fireEvent.click(box("Ben"));
    expect(sent()).toEqual([1]);
    expect(screen.getByTestId("publish-selection")).toHaveTextContent("1 of 2 selected");
    fireEvent.click(screen.getByTestId("publish-select-all"));
    expect(sent()).toEqual([1, 2]);
    fireEvent.click(screen.getByTestId("publish-select-all"));
    expect(sent()).toEqual([]);
    expect(screen.getByTestId("publish-dry-run")).toBeDisabled();
  });

  it("flags students without an attended TA meeting red; held and published rows can't be ticked", () => {
    table();
    const flagged = screen.getAllByTestId("publish-row").filter((r) => r.dataset.flagged === "true").map((r) => r.dataset.student);
    expect(flagged).toEqual(["Ben", "Dee"]);
    expect(box("Cy").disabled).toBe(true);
    expect(box("Dee").disabled).toBe(true);
    const ben = screen.getAllByTestId("publish-row").find((r) => r.dataset.student === "Ben")!;
    expect(within(ben).getByTestId("meeting-chip")).toHaveTextContent("No TA meeting");
    expect(screen.getByTestId("publish-selection")).toHaveTextContent("2 without a TA meeting or below the minimum rating (flagged red)");
  });

  it("is read-only for anyone but the reviewing admin", () => {
    table(false);
    expect(screen.getAllByRole("checkbox").every((c) => (c as HTMLInputElement).disabled)).toBe(true);
    expect(screen.getByTestId("publish-dry-run")).toBeDisabled();
  });
});
