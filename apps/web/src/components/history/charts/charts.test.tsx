// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { StatusCounts, TaskPastSummary } from "@/lib/history/responses/past-summary";
import { gradeStats } from "@/lib/history/responses/past-summary";
import { ScoreStrip } from "./ScoreStrip";
import { TaskBars } from "./TaskBars";
import { TaskHistograms } from "./TaskHistograms";
import { WeeklyActivity } from "./WeeklyActivity";

afterEach(cleanup);

const none: StatusCounts = { awaiting_review: 0, returned: 0, changed: 0, approved: 0, published: 0, imported: 0 };

function task(id: number, title: string, grades: number[], scaleMax: number, byStatus: Partial<StatusCounts>): TaskPastSummary {
  const counts = { ...none, ...byStatus };
  return { taskId: id, taskTitle: title, ...gradeStats(grades, scaleMax), count: Object.values(counts).reduce((a, b) => a + b, 0), byStatus: counts, grades: [...grades].sort((a, b) => a - b) };
}

const t1 = task(1, "Task 1", [40, 60, 80, 90], 100, { imported: 4 });
const t41 = task(2, "Task 4.1", [5, 6, 7, 8, 9.5], 10, { awaiting_review: 2, approved: 2, published: 1 });
const t2 = task(3, "Task 2", [50, 90], 100, { imported: 2 });

const frame = (el: HTMLElement) => el.querySelector<HTMLElement>("[data-chart-frame]")!;

describe("TaskBars", () => {
  it("stacks each task's gradings by review state, the total right of the box, the takeaway as the title", () => {
    const { container } = render(<TaskBars tasks={[t1, t41]} />);
    const panel = screen.getByTestId("chart-task-bars");
    expect(panel).toHaveTextContent("9 gradings in 2 tasks, most in Task 4.1 (5)");
    expect([...container.querySelectorAll("[data-segment]")].map((s) => s.getAttribute("data-segment"))).toEqual(["imported", "published", "approved", "awaiting_review"]);
    expect([...container.querySelectorAll("[data-segment] title")].map((t) => t.textContent)).toContain("Task 4.1, Approved: 2");
    expect(frame(panel).querySelector('[data-labels="end"]')!.textContent).toBe("45");
    expect(frame(panel).querySelector('[data-labels="y"]')!.textContent).toBe("Task 1Task 4.1");
    // a whole-number axis: 0..5 by 1, no half ticks
    expect(frame(panel).querySelector('[data-labels="x"]')!.textContent).toBe("012345");
    expect(frame(panel).querySelectorAll('[data-axis="x"] [data-tick="minor"]')).toHaveLength(0);
  });

  it("a legend with icon and label for the states present, and a table for screen readers", () => {
    render(<TaskBars tasks={[t1, t41]} />);
    const legend = screen.getByRole("list", { name: "Legend" });
    expect(within(legend).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Published", "Approved", "Awaiting review", "Imported"]);
    const table = screen.getByRole("table", { name: "Gradings per task, by review state" });
    expect(within(table).getAllByRole("row")[2].textContent).toBe("Task 4.1120020" + "5");
  });
});

describe("ScoreStrip", () => {
  it("one scale: dots per grade, the middle half as a box, the median tick, printed right of the box", () => {
    const { container } = render(<ScoreStrip tasks={[t1]} mixedScales={false} />);
    const panel = screen.getByTestId("chart-score-strip");
    expect(panel).toHaveTextContent("Task 1: median 70 points");
    expect(container.querySelectorAll("[data-dot]")).toHaveLength(4);
    expect(container.querySelectorAll("[data-iqr]")).toHaveLength(1);
    expect(container.querySelector("[data-median]")!.getAttribute("x1")).toBe("70%");
    expect(frame(panel).querySelector('[data-labels="end"]')!.textContent).toBe("70");
    expect(within(frame(panel)).getByText("Score (points)")).toBeInTheDocument();
  });

  it("tasks on different scales compare in % of each task's maximum", () => {
    const { container } = render(<ScoreStrip tasks={[t1, t41]} mixedScales />);
    const panel = screen.getByTestId("chart-score-strip");
    expect(panel).toHaveTextContent("Every task's median is 70% of each task's maximum");
    expect(within(frame(panel)).getByText("Score (% of the task's maximum)")).toBeInTheDocument();
    // Task 4.1's 9.5 of 10 sits at 95%
    expect([...container.querySelectorAll('[data-task="2"] [data-dot]')].map((d) => d.getAttribute("cx"))).toContain("95%");
    const table = screen.getByRole("table", { name: "Scores per task in % of each task's maximum" });
    expect(within(table).getAllByRole("row")[2].textContent).toBe("Task 4.1550%60%70%80%95%");
  });

  it("several tasks on one scale: the range of the medians, in points", () => {
    render(<ScoreStrip tasks={[t1, t2]} mixedScales={false} />);
    expect(screen.getByTestId("chart-score-strip")).toHaveTextContent("Every task's median is 70 points");
    cleanup();
    render(<ScoreStrip tasks={[task(4, "Task 3.1", [20, 30], 100, { imported: 2 }), t2]} mixedScales={false} />);
    expect(screen.getByTestId("chart-score-strip")).toHaveTextContent("Medians from 25 to 70 points");
  });

  it("says so honestly when nothing has points yet", () => {
    render(<ScoreStrip tasks={[task(3, "Task 3.2", [], 100, { imported: 2 })]} mixedScales={false} />);
    expect(screen.getByTestId("chart-score-strip")).toHaveTextContent("No grades to compare yet");
    expect(screen.queryByRole("img")).toBeNull();
  });
});

describe("WeeklyActivity", () => {
  const weeks = [
    { week: "2026-09-07", label: "7 Sep", count: 3 },
    { week: "2026-09-14", label: "14 Sep", count: 0 },
    { week: "2026-09-21", label: "21 Sep", count: 7 },
  ];

  it("a bar per week with gradings, counts above them, the busiest week as the title", () => {
    const { container } = render(<WeeklyActivity weeks={weeks} truncated={false} />);
    const panel = screen.getByTestId("chart-weekly");
    expect(panel).toHaveTextContent("Busiest week: 21 Sep, 7 gradings");
    expect(container.querySelectorAll("[data-bar]")).toHaveLength(2);
    expect(frame(panel).querySelector('[data-labels="values"]')!.textContent).toBe("37");
    expect(frame(panel).querySelector('[data-labels="x"]')!.textContent).toBe("7 Sep14 Sep21 Sep");
    expect(screen.getByRole("img", { name: "Gradings per week: 7 Sep 3, 14 Sep 0, 21 Sep 7" })).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "Gradings per week" })).getAllByRole("row")).toHaveLength(4);
  });

  it("says when earlier weeks are left out, and when there is nothing yet", () => {
    render(<WeeklyActivity weeks={weeks} truncated />);
    expect(screen.getByText("The latest 3 weeks; earlier ones are in the table.")).toBeInTheDocument();
    cleanup();
    render(<WeeklyActivity weeks={[]} truncated={false} />);
    expect(screen.getByTestId("chart-weekly")).toHaveTextContent("No grading activity yet");
  });
});

describe("TaskHistograms", () => {
  it("small multiples, each titled with its takeaway and drawn on its own scale", () => {
    render(<TaskHistograms tasks={[t1, t41]} />);
    const items = screen.getAllByTestId("history-histogram");
    expect(items.map((i) => i.querySelector("h4")!.textContent)).toEqual(["Task 1: 4 graded, median 70", "Task 4.1: 5 graded, median 7"]);
    expect(within(items[1]).getByRole("img", { name: /^Task 4\.1: grade distribution of 5 gradings, 0 to 10/ })).toBeInTheDocument();
    expect(screen.getByTestId("chart-histograms")).toHaveTextContent("2 tasks, each on its own scale");
  });
});
