// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { GradeHistogram } from "./GradeHistogram";

afterEach(cleanup);

const bins = [0, 0, 0, 0, 1, 0, 2, 5, 3, 1];

describe("GradeHistogram", () => {
  it("draws one bar per non-empty bin, each with a hover title, and names itself", () => {
    const { container } = render(<GradeHistogram bins={bins} median={74} scaleMax={100} label="Task 1" />);
    const chart = screen.getByRole("img", { name: "Task 1: grade distribution of 12 gradings, 0 to 100 in ten bins of 10; median 74" });
    expect(chart.querySelectorAll("[data-bar]")).toHaveLength(5);
    const titles = [...container.querySelectorAll("title")].map((t) => t.textContent);
    expect(titles).toContain("70–<80: 5 gradings");
    expect(titles).toContain("90–100: 1 grading");
    expect(titles).toContain("Median 74");
  });

  it("bars start at 0 and scale to the count axis, which leaves room for the labels above them", () => {
    const { container } = render(<GradeHistogram bins={bins} median={null} scaleMax={100} label="Task 1" />);
    const heights = [...container.querySelectorAll("[data-bar]")].map((b) => Number(b.getAttribute("data-h")));
    expect(Math.max(...heights)).toBeLessThan(120 - 12);
    expect(heights[0] * 5).toBeCloseTo(Math.max(...heights));
    for (const b of container.querySelectorAll("[data-bar]")) expect(Number(b.getAttribute("y")) + Number(b.getAttribute("height"))).toBeCloseTo(120);
    expect(container.querySelector("[data-median]")).toBeNull();
  });

  it("boxed axes: inward major and minor ticks on all four sides, labelled, with bold titles", () => {
    const { container } = render(<GradeHistogram bins={bins} median={74} scaleMax={100} label="Task 1" />);
    expect(container.querySelector("[data-box]")).not.toBeNull();
    // x: majors 0..100 by 20, one minor between each, drawn on the bottom and the top
    const x = container.querySelector('[data-axis="x"]')!;
    expect(x.querySelectorAll('[data-tick="major"]')).toHaveLength(6);
    expect(x.querySelectorAll('[data-tick="minor"]')).toHaveLength(5);
    expect(x.querySelectorAll('[data-tick="major"] line')).toHaveLength(12);
    expect(container.querySelector('[data-labels="x"]')!.textContent).toBe("020406080100");
    expect(container.querySelector('[data-labels="y"]')!.textContent).toMatch(/^0/);
    const frame = within(container.querySelector<HTMLElement>("[data-chart-frame]")!);
    expect(frame.getByText("Score (points)")).toHaveClass("font-semibold");
    expect(frame.getByText("Gradings")).toHaveClass("font-semibold");
    // counts sit above their bars
    expect(container.querySelector('[data-labels="values"]')!.textContent).toBe("12531");
  });

  it("bins over the task's own scale", () => {
    render(<GradeHistogram bins={[0, 0, 0, 0, 0, 1, 1, 0, 2, 0]} median={8} scaleMax={10} label="Task 4.1" />);
    expect(screen.getByRole("img", { name: /0 to 10 in ten bins of 1; median 8$/ })).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Task 4.1: gradings per grade range" });
    expect(within(table).getAllByRole("row")[9].textContent).toBe("8–<92");
  });

  it("has a table of the same numbers for screen readers", () => {
    render(<GradeHistogram bins={bins} median={74} scaleMax={100} label="Task 1" />);
    const table = screen.getByRole("table", { name: "Task 1: gradings per grade range" });
    const cells = within(table).getAllByRole("row").slice(1).map((r) => r.textContent);
    expect(cells).toHaveLength(10);
    expect(cells[7]).toBe("70–<805");
    expect(cells[9]).toBe("90–1001");
  });

  it("the compact version has no count labels on the bars", () => {
    const { container } = render(<GradeHistogram bins={bins} median={74} scaleMax={100} label="Task 1" compact />);
    expect(container.querySelectorAll("[data-bar]")).toHaveLength(5);
    expect(container.querySelector('[data-labels="values"]')).toBeNull();
  });

  it("says so when there is nothing to plot", () => {
    render(<GradeHistogram bins={Array(10).fill(0)} median={null} scaleMax={100} label="Task 1" />);
    expect(screen.getByText("No grades to plot yet")).toBeInTheDocument();
  });
});
