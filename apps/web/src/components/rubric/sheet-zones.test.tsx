// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScoreBreakdown } from "@/components/grades/ScoreBreakdown";
import { SheetHost, type SheetHostProps } from "@/components/workspace/SheetHost";
import { bonusSheet } from "@/lib/rubrics/bonus-fixture";
import { type Answers, unitsOf } from "@/lib/rubrics/model";
import { GradingSheet } from "./GradingSheet";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/components/ai/actions", () => ({ quickSetupAiKeyAction: vi.fn() }));

afterEach(cleanup);

/** S53: bonus parts and comment fields stand out on the sheet; the points show the compulsory part, the bonus and a capped total. */
const sheet = bonusSheet();
const units = unitsOf(sheet);
const COMMENT = "Plot axes unlabeled (−0). Nice bonus.";

function answers(bonus: "Yes" | "No"): Answers {
  const a: Answers = {};
  for (const u of units) if (u.options.length) a[u.key] = u.title.startsWith("[Bonus]") ? bonus : "Yes";
  a[units.find((u) => u.role === "student_comment")!.key] = COMMENT;
  return a;
}

const unitEl = (title: string) => screen.getAllByTestId("sheet-unit").find((el) => el.textContent?.includes(title))!;

describe("S53: grading-sheet zones and the score split", () => {
  it("tints the bonus question and both comment fields, each with its chip; ordinary rows stay plain", () => {
    render(<GradingSheet rubric={sheet} answers={answers("No")} mode="view" layout="full" />);
    expect(unitEl("[Bonus] The image").dataset.zone).toBe("bonus");
    expect(within(unitEl("[Bonus] The image")).getByTestId("zone-chip-bonus")).toHaveTextContent("Bonus");
    expect(unitEl("Comments: reasons").dataset.zone).toBe("comment");
    expect(within(unitEl("Comments: reasons")).getByTestId("zone-chip-comment")).toHaveTextContent("To the student");
    expect(within(unitEl("Comments to the teachers")).getByTestId("zone-chip-teacher_comment")).toHaveTextContent("To the teachers");
    expect(unitEl("The node starts").dataset.zone).toBeUndefined();
  });

  it("a grid titled as a bonus is one tinted block with a single chip on its title", () => {
    const grid = bonusSheet();
    const item = grid.sections[0].items[0];
    if (item.type === "grid") item.title = "Criterion 6. Bonus task: the node";
    render(<GradingSheet rubric={grid} answers={{}} mode="view" layout="full" />);
    const block = screen.getAllByTestId("zone-chip-bonus")[0].closest("fieldset")!;
    expect(block.dataset.zone).toBe("bonus");
    expect(within(block).getAllByTestId("zone-chip-bonus")).toHaveLength(1);
  });

  it("the header shows compulsory, bonus and a total that never passes the task's maximum", () => {
    render(<GradingSheet rubric={sheet} answers={answers("Yes")} mode="view" layout="full" showPoints />);
    expect(screen.getByTestId("sheet-points-compulsory")).toHaveTextContent("Compulsory 100/100");
    expect(screen.getByTestId("sheet-points-bonus")).toHaveTextContent("Bonus +10/10");
    expect(screen.getByTestId("sheet-points-total")).toHaveTextContent("Total 100 pts (max 100)");
    expect(screen.getByTestId("sheet-points")).toHaveTextContent("110 on the sheet, capped at 100");
  });

  it("the Submit summary shows the split and the comment written in a field the import didn't mark", () => {
    const props: SheetHostProps = {
      rubric: sheet,
      versionId: 1,
      initialAnswers: answers("Yes"),
      initialLayout: "full",
      autoAnswers: {},
      lockedKeys: [],
      mode: "complete",
      canResubmit: false,
      toSheet: false,
      nextHref: null,
      commentSnippets: [],
      scoreCap: 100,
      saveDraft: vi.fn(async () => ({ ok: true })),
      submit: vi.fn(async () => ({ ok: true })),
    };
    render(<SheetHost {...props} />);
    fireEvent.click(screen.getByRole("button", { name: /submit/i }));
    const summary = screen.getByTestId("submit-summary");
    expect(within(summary).getByTestId("summary-compulsory")).toHaveTextContent("100 of 100");
    expect(within(summary).getByTestId("summary-bonus")).toHaveTextContent("+10 of 10");
    expect(within(summary).getByTestId("summary-points")).toHaveTextContent("100 of 100");
    expect(within(summary).getByTestId("summary-capped")).toHaveTextContent("adds up to 110");
    expect(summary).toHaveTextContent(COMMENT);
  });

  it("the score breakdown (review page) lists the compulsory and bonus parts above the rubric total", () => {
    const parts = { compulsory: { points: 85, max: 100 }, bonus: { points: 5, max: 10 } };
    render(<ScoreBreakdown score={{ rubricScore: 90, adjustments: [], override: null, computed: 90, final: 90, parts }} />);
    expect(screen.getByTestId("score-compulsory")).toHaveTextContent("85 of 100");
    expect(screen.getByTestId("score-bonus")).toHaveTextContent("+5 of 10");
    expect(screen.getByText("Rubric score (both parts)")).toBeInTheDocument();
  });
});
