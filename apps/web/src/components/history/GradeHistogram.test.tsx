// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { GradeHistogram } from "./GradeHistogram";

afterEach(cleanup);

const bins = [0, 0, 0, 0, 1, 0, 2, 5, 3, 1];

describe("GradeHistogram", () => {
  it("draws one bar per non-empty bin, each with a hover title, and names itself", () => {
    const { container } = render(<GradeHistogram bins={bins} median={74} max={96} label="Task 1" />);
    const chart = screen.getByRole("img", { name: "Task 1: grade distribution of 12 gradings, 0 to 100 in steps of 10; median 74" });
    expect(chart.querySelectorAll("[data-bar]")).toHaveLength(5);
    const titles = [...container.querySelectorAll("title")].map((t) => t.textContent);
    expect(titles).toContain("70–<80: 5 gradings");
    expect(titles).toContain("90–100: 1 grading");
    expect(titles).toContain("Median 74");
  });

  it("the tallest bar fills the plot; the others scale to it", () => {
    const { container } = render(<GradeHistogram bins={bins} median={null} max={96} label="Task 1" />);
    const heights = [...container.querySelectorAll("[data-bar]")].map((b) => Number(b.getAttribute("data-h")));
    expect(Math.max(...heights)).toBe(48);
    expect(heights[0]).toBeCloseTo(48 / 5);
    expect(container.querySelector("[data-median]")).toBeNull();
  });

  it("has a table of the same numbers for screen readers", () => {
    render(<GradeHistogram bins={bins} median={74} max={96} label="Task 1" />);
    const table = screen.getByRole("table", { name: "Task 1: gradings per grade range" });
    const cells = within(table).getAllByRole("row").slice(1).map((r) => r.textContent);
    expect(cells).toHaveLength(10);
    expect(cells[7]).toBe("70–<805");
    expect(cells[9]).toBe("90–1001");
  });

  it("grades over 100 are counted in the last bar, and the chart says so", () => {
    render(<GradeHistogram bins={bins} median={74} max={112} label="Task 1" />);
    expect(screen.getByRole("img", { name: /; grades over 100 \(highest 112\) are counted in 90–100$/ })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Task 1: gradings per grade range; grades over 100 (highest 112) are counted in 90–100" })).toBeInTheDocument();
    expect(screen.getByText("Over 100 counted in the last bar")).toBeInTheDocument();
  });

  it("says so when there is nothing to plot", () => {
    render(<GradeHistogram bins={Array(10).fill(0)} median={null} max={null} label="Task 1" />);
    expect(screen.getByText("No grades to plot")).toBeInTheDocument();
  });
});
