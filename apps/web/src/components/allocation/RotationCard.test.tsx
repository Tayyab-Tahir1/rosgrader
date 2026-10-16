// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { rotationEntries } from "@/app/(app)/_lib/view";
import type { PriorGrading } from "@/lib/allocation/rotation";
import { RotationCard } from "./RotationCard";

afterEach(cleanup);

const graded: PriorGrading = {
  by: "user",
  graderId: 2,
  graderName: "Grader Alpha",
  taskId: 11,
  taskTitle: "Task 4.0",
  gradedAt: new Date("2026-10-08T12:00:00Z"),
  points: 8,
  commentFirstLine: "Nice launch file.",
  distance: 2,
};
const assigned: PriorGrading = { ...graded, taskId: 12, taskTitle: "Task 4.1", gradedAt: null, points: null, commentFirstLine: null, distance: 1, assigned: true };

describe("RotationCard (S46: an earlier allocation not graded yet)", () => {
  it("lists it as assigned, without points, a date or a link to a grade", () => {
    const entries = rotationEntries([graded, assigned], 7, () => true);
    expect(entries.map((e) => [e.taskTitle, e.assigned, e.href])).toEqual([
      ["Task 4.0", false, "/review/11/7?view=1"],
      ["Task 4.1", true, null],
    ]);
    render(<RotationCard label="Assigned to you in the previous task" heading="Student 07 was assigned to you before (not graded yet)" mine={entries} others={[]} testId="chip" />);
    fireEvent.click(screen.getByTestId("chip"));
    const card = screen.getByTestId("rotation-card");
    expect(card).toHaveTextContent("Student 07 was assigned to you before (not graded yet)");
    const [first, second] = card.querySelectorAll("li");
    expect(first).toHaveTextContent("8 pts");
    expect(first).toHaveTextContent("Open that grade");
    expect(second).toHaveTextContent("Task 4.1Assigned, not gradedGrader Alpha");
    expect(second).not.toHaveTextContent("pts");
    expect(second).not.toHaveTextContent("date unknown");
    expect(second).not.toHaveTextContent("Open that grade");
  });
});
