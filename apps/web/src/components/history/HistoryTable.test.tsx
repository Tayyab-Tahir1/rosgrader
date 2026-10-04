// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { HistoryItem } from "./HistoryRows";
import { HistoryTable } from "./HistoryTable";
import { parseHistoryParams } from "./params";

afterEach(cleanup);

const row = (i: number, over: Partial<HistoryItem> = {}): HistoryItem => ({
  id: i,
  taskId: 3,
  taskTitle: "Task 1",
  studentId: 10 + i,
  studentName: `Student ${String(i).padStart(2, "0")}`,
  studentCode: `90000${i}`,
  grade: 70 + i,
  gradedAt: new Date(Date.UTC(2026, 8, i, 8)),
  graderName: "Grader Alpha",
  latest: true,
  source: "upload",
  whenText: `${i} Sep 11:00`,
  href: `/review/3/${10 + i}?view=1`,
  detail: { commentStudent: `Comment ${i}.`, answers: { "Criterion 1": "Yes", "<b>Criterion 2</b>": "<i>No</i>" } },
  ...over,
});

const base = {
  items: [row(1), row(2, { grade: null, latest: false, source: "sheet" as const, studentName: "<b>Student</b> 02", href: null, detail: null })],
  total: 30,
  page: 1,
  pageSize: 25,
  tasks: [{ taskId: 3, taskTitle: "Task 1" }],
};

describe("HistoryTable", () => {
  it("lists the rows; each student links to their review page; text stays text", () => {
    const { container } = render(<HistoryTable {...base} params={parseHistoryParams({}, { isAdmin: false })} isAdmin={false} />);
    const table = screen.getByRole("table", { name: "Past grading" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByRole("link", { name: "Student 01" })).toHaveAttribute("href", "/review/3/11?view=1");
    expect(rows[0]).toHaveTextContent("71");
    expect(rows[0]).toHaveTextContent("Imported file");
    expect(rows[1]).toHaveTextContent("—");
    expect(rows[1]).toHaveTextContent("earlier");
    expect(rows[1]).toHaveTextContent("Google Sheet");
    expect(container.querySelector("b")).toBeNull();
    expect(within(table).queryByRole("columnheader", { name: /Grader/ })).toBeNull();
  });

  it("a student the viewer could not open is plain text, not a dead-end link", () => {
    render(<HistoryTable {...base} params={parseHistoryParams({}, { isAdmin: false })} isAdmin={false} />);
    const second = screen.getAllByTestId("history-row")[1];
    expect(within(second).queryByRole("link")).toBeNull();
    expect(second).toHaveTextContent("<b>Student</b> 02");
  });

  it("a row with details opens in place: the comment to the student and the answers, as text", () => {
    const { container } = render(<HistoryTable {...base} params={parseHistoryParams({}, { isAdmin: false })} isAdmin={false} />);
    const button = screen.getByRole("button", { name: "Answers and comment: Student 01, Task 1" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Comment 1.")).toBeNull();
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    const detail = container.querySelector(`#${button.getAttribute("aria-controls")}`)!;
    expect(detail).toHaveTextContent("To the student: Comment 1.");
    expect(detail).toHaveTextContent("Criterion 1Yes");
    expect(detail).toHaveTextContent("<b>Criterion 2</b><i>No</i>");
    expect(container.querySelector("i, b")).toBeNull();
    fireEvent.click(button);
    expect(screen.queryByText("Comment 1.")).toBeNull();
    // a row without details has no button
    expect(within(screen.getAllByTestId("history-row")[1]).queryByRole("button")).toBeNull();
  });

  it("headers sort: the active one says so and flips; the others start at their default", () => {
    render(<HistoryTable {...base} params={parseHistoryParams({ sort: "grade" }, { isAdmin: false })} isAdmin={false} />);
    const grade = screen.getByRole("columnheader", { name: /Grade/ });
    expect(grade).toHaveAttribute("aria-sort", "ascending");
    expect(within(grade).getByRole("link")).toHaveAttribute("href", "/queue/history?sort=grade&dir=desc");
    expect(screen.getByRole("columnheader", { name: /Date/ })).not.toHaveAttribute("aria-sort");
  });

  it("admins get the scope choice; the all-graders scope adds a grader column", () => {
    render(<HistoryTable {...base} params={parseHistoryParams({ scope: "all" }, { isAdmin: true })} isAdmin />);
    expect(screen.getByRole("combobox", { name: "Whose grading" })).toHaveValue("all");
    expect(screen.getByRole("columnheader", { name: "Grader" })).toBeInTheDocument();
  });

  it("graders get no scope choice", () => {
    render(<HistoryTable {...base} params={parseHistoryParams({}, { isAdmin: false })} isAdmin={false} />);
    expect(screen.queryByRole("combobox", { name: "Whose grading" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Task" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Find a student" })).toBeInTheDocument();
  });

  it("pages: shows the range and links to the next page only", () => {
    render(<HistoryTable {...base} params={parseHistoryParams({}, { isAdmin: false })} isAdmin={false} />);
    const nav = screen.getByRole("navigation", { name: "Pages" });
    expect(nav).toHaveTextContent("1–25 of 30");
    expect(within(nav).getByRole("link", { name: "Next page" })).toHaveAttribute("href", "/queue/history?page=2");
    expect(within(nav).queryByRole("link", { name: "Previous page" })).toBeNull();
  });

  it("says when nothing matches, without an empty pager", () => {
    render(<HistoryTable {...base} items={[]} total={0} params={parseHistoryParams({ q: "zz" }, { isAdmin: false })} isAdmin={false} />);
    expect(screen.getByText("No past grading matches these filters.")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Pages" })).toBeNull();
  });

  it("a Sort by choice in the filters, so small screens without the Date and Task headers can sort too", () => {
    render(<HistoryTable {...base} params={parseHistoryParams({ sort: "grade", dir: "desc" }, { isAdmin: false })} isAdmin={false} />);
    const order = screen.getByRole("combobox", { name: "Sort by" });
    expect(order).toHaveValue("grade:desc");
    expect([...order.querySelectorAll("option")].map((o) => o.value)).toEqual(["date:desc", "date:asc", "grade:desc", "grade:asc", "student:asc", "task:asc"]);
  });
});
