// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PastGradings, type ShownPastGrading } from "./PastGradings";

afterEach(cleanup);

const g = (over: Partial<ShownPastGrading> = {}): ShownPastGrading => ({
  id: 1,
  taskId: 1,
  taskTitle: "Task 1",
  studentId: 1,
  studentName: "Synthetic Student 01",
  graderName: "Grader Alpha",
  gradedAt: new Date(0),
  when: "12 Mar 10:00",
  grade: 72.5,
  answers: { "Criterion 1": "Yes", "<b>bold</b>": "<script>alert(1)</script>" },
  commentStudent: "Good structure.",
  latest: false,
  label: "Imported (responses sheet)",
  ...over,
});

describe("PastGradings", () => {
  it("one line with grade, date and grader; then the comment; the answers collapsed and as plain text", () => {
    const { container } = render(<PastGradings items={[g()]} />);
    const list = screen.getByTestId("past-gradings");
    const head = screen.getByTestId("past-grading-head");
    expect(head).toHaveTextContent("72.50 points · 12 Mar 10:00 · Grader Alpha · Task 1");
    expect(head).toHaveTextContent("Imported · earlier grading");
    expect(head.querySelector("[title]")).toHaveAttribute("title", "Imported (responses sheet)");
    expect(head.nextElementSibling).toHaveTextContent("To the student: Good structure.");
    expect(container.querySelector("details")).not.toHaveAttribute("open");
    expect(list).toHaveTextContent("To the student: Good structure.");
    expect(list).toHaveTextContent("<script>alert(1)</script>");
    expect(container.querySelector("script, b")).toBeNull();
    expect(screen.queryByTestId("past-grading-teachers")).toBeNull();
  });

  it("shows the teachers' comment only when the admin copy carries it; nothing when empty", () => {
    render(<PastGradings items={[g({ latest: true, commentTeachers: "Borderline." })]} />);
    expect(screen.getByTestId("past-grading-teachers")).toHaveTextContent("Borderline.");
    cleanup();
    const { container } = render(<PastGradings items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
