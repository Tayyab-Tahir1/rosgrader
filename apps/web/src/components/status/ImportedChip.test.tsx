// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { WORKBOOK_GRADER } from "@/lib/history/responses/workbook-grader";
import { ImportedChip, importedView, ResubmittedChip } from "./ImportedChip";

afterEach(cleanup);

describe("ImportedChip (S27)", () => {
  it("shows the imported grade with who and when in its title — never the app-grade look", () => {
    const view = importedView({ grade: 93.333, gradedAt: new Date("2026-03-05T12:30:05Z"), graderName: "Grader Alpha", resubmitted: false }, (d) => d.toISOString().slice(0, 10));
    expect(view).toEqual({ label: "93.33 · imported", title: "Graded on the responses sheet by Grader Alpha on 2026-03-05 — not an app grade", resubmitted: false });
    render(<ImportedChip view={view} />);
    const chip = screen.getByTestId("imported-chip");
    expect(chip).toHaveTextContent("93.33 · imported");
    expect(chip).toHaveAttribute("title", view.title);
    expect(chip).not.toHaveAttribute("data-status", "graded");
  });

  it("a grading without a number says so", () => {
    expect(importedView({ grade: null, gradedAt: new Date(0), graderName: "X", resubmitted: false }, () => "d").label).toBe("Imported · no grade");
  });

  it("S39: a Done mark from the grading workbook reads as graded, with Moodle's points once there", () => {
    const base = { source: "excel" as const, gradedAt: new Date("2026-10-08T12:00:00Z"), graderName: "Grader Alpha", resubmitted: false };
    const pending = importedView({ ...base, grade: null }, (d) => d.toISOString().slice(0, 10));
    expect(pending.label).toBe("Graded · points pending");
    expect(pending.title).toBe("Marked done in the grading workbook (held by Grader Alpha), imported 2026-10-08; the points show once Moodle has them — not an app grade");
    expect(importedView({ ...base, graderName: WORKBOOK_GRADER, grade: null }, () => "d").title).toMatch(/^Marked done in the grading workbook, imported d;/);
    expect(importedView({ ...base, grade: 8.5 }, () => "d").label).toBe("8.5 · Moodle");
  });

  it("a resubmission after the imported grade is to do again, and says why", () => {
    render(<ResubmittedChip title="Graded on the sheet on 2026-03-05" />);
    expect(screen.getByTestId("resubmitted-chip")).toHaveTextContent("Resubmitted after the imported grade");
  });
});
