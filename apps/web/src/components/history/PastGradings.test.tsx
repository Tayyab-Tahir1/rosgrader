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
    expect(list.querySelector("li details")).not.toHaveAttribute("open");
    expect(list).toHaveTextContent("To the student: Good structure.");
    expect(list).toHaveTextContent("<script>alert(1)</script>");
    expect(container.querySelector("script, b")).toBeNull();
    expect(screen.queryByTestId("past-grading-teachers")).toBeNull();
  });

  it("S34: the section starts collapsed to its header — the count and the newest grade — and opens on a click", () => {
    render(<PastGradings items={[g({ id: 2, grade: 80, when: "20 Mar 09:00", latest: true }), g()]} />);
    const section = screen.getByTestId("past-gradings").querySelector("details")!;
    const toggle = screen.getByTestId("past-gradings-toggle");
    expect(section).not.toHaveAttribute("open");
    expect(toggle).toHaveTextContent("Past gradings 2");
    expect(toggle).toHaveTextContent("latest 80 points · 20 Mar 09:00");
    expect(screen.getByRole("heading", { name: /Past gradings/ })).toBeInTheDocument();
    toggle.click();
    expect(section).toHaveAttribute("open");
  });

  it("shows the teachers' comment only when the admin copy carries it; nothing when empty", () => {
    render(<PastGradings items={[g({ latest: true, commentTeachers: "Borderline." })]} />);
    expect(screen.getByTestId("past-grading-teachers")).toHaveTextContent("Borderline.");
    cleanup();
    const { container } = render(<PastGradings items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
