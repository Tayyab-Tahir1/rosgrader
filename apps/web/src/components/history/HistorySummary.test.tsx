// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { TaskPastSummary } from "@/lib/history/responses/past-summary";
import { GraderBreakdown, HistorySummary } from "./HistorySummary";

afterEach(cleanup);

const task = (over: Partial<TaskPastSummary> = {}): TaskPastSummary => ({
  taskId: 1,
  taskTitle: "Task 1",
  count: 3,
  graded: 2,
  mean: 81.25,
  median: 81.25,
  min: 72.5,
  max: 90,
  bins: [0, 0, 0, 0, 0, 0, 0, 1, 0, 1],
  ...over,
});

const totals = { gradings: 4, tasks: 2, mean: 85.83, latest: new Date("2026-09-25T10:00:00Z") };

describe("HistorySummary", () => {
  it("shows the four KPI tiles", () => {
    render(<HistorySummary totals={totals} tasks={[task()]} latestText="25 Sep 13:00" taskHref={(id) => `/queue/${id}`} taskLinkLabel="Open the queue" />);
    const kpis = screen.getByRole("list", { name: "Totals" });
    // the latest grading per student and task, like the cards (totals.gradings would also count earlier ones)
    expect(within(kpis).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Gradings3", "Tasks covered2", "Average grade85.83", "Latest activity25 Sep 13:00"]);
  });

  it("one card per task: count, average, min/median/max, the chart and a link", () => {
    render(
      <HistorySummary
        totals={totals}
        tasks={[task(), task({ taskId: 2, taskTitle: "Task 3.1", count: 1, graded: 1, mean: 100, median: 100, min: 100, max: 100, bins: [0, 0, 0, 0, 0, 0, 0, 0, 0, 1] })]}
        latestText="25 Sep 13:00"
        taskHref={(id) => `/queue/${id}`}
        taskLinkLabel="Open the queue"
      />,
    );
    const cards = screen.getAllByTestId("history-task");
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent("Task 1");
    expect(cards[0]).toHaveTextContent("3 gradings · 1 without a grade");
    expect(cards[0]).toHaveTextContent("avg81.25");
    expect(within(cards[0]).getByRole("list", { name: "Task 1: lowest, median and highest grade" })).toHaveTextContent("min72.5median81.25max90");
    expect(within(cards[0]).getByRole("img", { name: /^Task 1: grade distribution of 2 gradings/ })).toBeInTheDocument();
    expect(within(cards[1]).getByRole("link", { name: "Open the queue: Task 3.1" })).toHaveAttribute("href", "/queue/2");
    expect(cards[1]).toHaveTextContent("1 grading");
    expect(cards[1]).not.toHaveTextContent("without a grade");
  });

  it("shows dashes when nothing has a grade", () => {
    render(
      <HistorySummary
        totals={{ ...totals, mean: null }}
        tasks={[task({ graded: 0, mean: null, median: null, min: null, max: null, bins: Array(10).fill(0) })]}
        latestText="—"
        taskHref={(id) => `/queue/${id}`}
        taskLinkLabel="Open the queue"
      />,
    );
    expect(screen.getByRole("list", { name: "Totals" })).toHaveTextContent("Average grade—");
    expect(screen.getByTestId("history-task")).toHaveTextContent("avg—");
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
