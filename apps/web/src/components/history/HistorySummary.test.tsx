// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { PastGradingSummary, StatusCounts, TaskPastSummary } from "@/lib/history/responses/past-summary";
import { GraderBreakdown, HistorySummary } from "./HistorySummary";

afterEach(cleanup);

const none: StatusCounts = { awaiting_review: 0, returned: 0, changed: 0, approved: 0, published: 0, imported: 0 };

const task = (over: Partial<TaskPastSummary> = {}): TaskPastSummary => ({
  taskId: 1,
  taskTitle: "Task 1",
  count: 3,
  graded: 2,
  mean: 81.25,
  median: 81.25,
  q1: 76.88,
  q3: 85.63,
  min: 72.5,
  max: 90,
  scaleMax: 100,
  bins: [0, 0, 0, 0, 0, 0, 0, 1, 0, 1],
  byStatus: { ...none, imported: 3 },
  grades: [72.5, 90],
  ...over,
});

const totals: PastGradingSummary["totals"] = {
  gradings: 4,
  tasks: 2,
  mean: 85.83,
  meanPct: 85.83,
  mixedScales: false,
  latest: new Date("2026-09-25T10:00:00Z"),
  byStatus: { ...none, awaiting_review: 1, approved: 2, imported: 3 },
  tests: 0,
};

const props = { totals, latestText: "25 Sep 13:00", taskHref: (id: number) => `/queue/${id}`, taskLinkLabel: "Open the queue" };

describe("HistorySummary", () => {
  it("shows the four KPI tiles", () => {
    render(<HistorySummary {...props} tasks={[task()]} />);
    const kpis = screen.getByRole("list", { name: "Totals" });
    // the latest grading per student and task, like the cards (totals.gradings would also count earlier ones)
    expect(within(kpis).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Gradings3", "Tasks covered2", "Average grade85.83", "Latest activity25 Sep 13:00"]);
  });

  it("the review ledger: awaiting review, returned, approved and published always, other states when present", () => {
    render(<HistorySummary {...props} tasks={[task()]} />);
    const ledger = screen.getByRole("list", { name: "By review state" });
    expect(within(ledger).getAllByTestId("history-state").map((li) => li.textContent)).toEqual(["Published0", "Approved2", "Returned0", "Awaiting review1", "Imported3"]);
  });

  it("tasks on different scales: the average is in % of each task's maximum", () => {
    render(<HistorySummary {...props} totals={{ ...totals, mixedScales: true, meanPct: 71.5 }} tasks={[task()]} />);
    expect(screen.getByRole("list", { name: "Totals" })).toHaveTextContent("Average (% of max)71.5%");
  });

  it("one card per task: count, average on its scale, review states, min/median/max, the chart and a link", () => {
    render(
      <HistorySummary
        {...props}
        tasks={[
          task(),
          task({ taskId: 2, taskTitle: "Task 4.1", count: 1, graded: 1, mean: 9, median: 9, min: 9, max: 9, scaleMax: 10, bins: [0, 0, 0, 0, 0, 0, 0, 0, 0, 1], byStatus: { ...none, approved: 1 } }),
        ]}
      />,
    );
    const cards = screen.getAllByTestId("history-task");
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent("Task 1");
    expect(cards[0]).toHaveTextContent("3 gradings · 1 without a grade");
    expect(cards[0]).toHaveTextContent("avg81.25/100");
    expect(within(cards[0]).getByRole("list", { name: "Task 1: lowest, median and highest grade" })).toHaveTextContent("min72.5median81.25max90");
    expect(within(cards[0]).getByRole("img", { name: /^Task 1: grade distribution of 2 gradings/ })).toBeInTheDocument();
    expect(within(cards[0]).getByRole("list", { name: "Task 1: review states" })).toHaveTextContent("3 Imported");
    expect(cards[1]).toHaveTextContent("avg9/10");
    expect(within(cards[1]).getByRole("list", { name: "Task 4.1: review states" })).toHaveTextContent("1 Approved");
    expect(within(cards[1]).getByRole("link", { name: "Open the queue: Task 4.1" })).toHaveAttribute("href", "/queue/2");
    expect(cards[1]).toHaveTextContent("1 grading");
    expect(cards[1]).not.toHaveTextContent("without a grade");
  });

  it("shows dashes when nothing has a grade", () => {
    render(<HistorySummary {...props} totals={{ ...totals, mean: null }} tasks={[task({ graded: 0, mean: null, median: null, q1: null, q3: null, min: null, max: null, bins: Array(10).fill(0), grades: [] })]} latestText="n/a" />);
    expect(screen.getByRole("list", { name: "Totals" })).toHaveTextContent("Average grade—");
    expect(screen.getByTestId("history-task")).toHaveTextContent("avg—");
  });

  it("says when test grades are listed (safe mode)", () => {
    render(<HistorySummary {...props} totals={{ ...totals, tests: 2 }} tasks={[task()]} />);
    expect(screen.getByRole("list", { name: "By review state" })).toHaveTextContent("2 test grades listed (safe mode)");
  });
});

describe("GraderBreakdown", () => {
  it("lists gradings per grader as labelled bars, the most first, with the unmatched rows flagged", () => {
    render(
      <GraderBreakdown
        byGrader={[
          { name: "Grader Bravo", count: 6 },
          { name: "Grader Alpha", count: 3 },
        ]}
        unmatched={2}
      />,
    );
    const rows = screen.getAllByTestId("grader-bar");
    expect(rows.map((r) => r.textContent)).toEqual(["Grader Bravo6", "Grader Alpha3"]);
    expect(rows[1].querySelector("[data-share]")).toHaveStyle({ width: "50%" });
    expect(screen.getByTestId("unmatched-rows")).toHaveTextContent("2 rows under a sheet email that matches nobody");
  });

  it("no unmatched badge when every row is matched", () => {
    render(<GraderBreakdown byGrader={[{ name: "Grader Alpha", count: 1 }]} unmatched={0} />);
    expect(screen.queryByTestId("unmatched-rows")).toBeNull();
  });
});
