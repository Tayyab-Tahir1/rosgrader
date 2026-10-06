// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_IMAGE_SHA, DEMO_RUBRIC, DEMO_VIDEO_SHA } from "@/lib/rubrics/demo";
import { type Answers, type Rubric, unitsOf, withDerivedKeys } from "@/lib/rubrics/model";
import { type AutoAnswers, seedAnswers } from "@/lib/rubrics/sheet";
import { GradingSheet, type GradingSheetProps } from "./GradingSheet";

afterEach(cleanup);

const units = unitsOf(DEMO_RUBRIC);
const unit = (row: string) => units.find((u) => u.row === row || u.title === row)!;
const folder = unit("The package folder is named ias0220_xxxxxx");
const urdf = unit("The robot description is in urdf/robot.urdf.xacro");
const spacing = unit("Wheel spacing is 0.35 m");

const AUTO: AutoAnswers = {
  [folder.key]: { answer: "Yes", confidence: 0.95, evidence: "folder ias0220_123456/" },
  [urdf.key]: { answer: "Yes", confidence: 0.9 },
  [spacing.key]: { answer: "No", confidence: 0.7, evidence: "spacing 0.30 m in robot.urdf.xacro:42" },
};

function Harness(props: Partial<GradingSheetProps> & { initial?: Answers; onAnswers?: (a: Answers) => void }) {
  const { initial, onAnswers, ...rest } = props;
  const [answers, setAnswers] = useState<Answers>(initial ?? seedAnswers(DEMO_RUBRIC, AUTO));
  return (
    <GradingSheet
      rubric={DEMO_RUBRIC}
      autoAnswers={AUTO}
      mode="complete"
      {...rest}
      answers={answers}
      onChange={(a) => {
        setAnswers(a);
        onAnswers?.(a);
      }}
    />
  );
}

/** Every required unit answered with its first option / some text. */
function complete(r: Rubric = DEMO_RUBRIC): Answers {
  return Object.fromEntries(
    unitsOf(r)
      .filter((u) => u.required)
      .map((u) => [u.key, u.options.length ? u.options[0].label : "synthetic text"]),
  );
}

const rowOf = (key: string) => {
  const el = screen.getAllByTestId("sheet-unit").find((e) => e.dataset.unitKey === key);
  if (!el) throw new Error(`no row ${key}`);
  return el;
};

describe("GradingSheet — complete mode", () => {
  it("keeps Submit disabled until every required item is answered, listing the missing ones", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const almost = complete();
    delete almost[spacing.key];
    render(<Harness initial={almost} onSubmit={onSubmit} />);
    const submit = screen.getByTestId("sheet-submit");
    expect(submit).toBeDisabled();
    expect(screen.getByTestId("sheet-progress")).toHaveTextContent(`${units.filter((u) => u.required).length - 1}/12 answered · 1 left`);
    await user.click(screen.getByRole("button", { name: /1 required item left/ }));
    const list = screen.getByTestId("missing-list");
    expect(within(list).getByRole("button", { name: /Wheel spacing is 0.35 m/ })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /All/ }));
    await user.click(within(rowOf(spacing.key)).getByText("Yes"));
    expect(submit).toBeEnabled();
    await user.click(submit);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ [spacing.key]: "Yes" }));
  });

  it("filters rows into Needs you · Auto — verify · Edited · All with live counts", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const tab = (name: RegExp) => screen.getByRole("tab", { name });
    expect(tab(/Needs you/)).toHaveAttribute("aria-selected", "true");
    expect(tab(/Needs you/)).toHaveTextContent("9");
    expect(tab(/Auto — verify/)).toHaveTextContent("3");
    expect(tab(/Edited/)).toHaveTextContent("0");
    expect(tab(/All/)).toHaveTextContent("12");
    expect(screen.getAllByTestId("sheet-unit")).toHaveLength(9);

    await user.click(within(rowOf(unit("Wheel diameter is 0.10 m").key)).getByText("Yes"));
    expect(tab(/Needs you/)).toHaveTextContent("8");
    expect(screen.getAllByTestId("sheet-unit")).toHaveLength(9);

    await user.click(tab(/Auto — verify/));
    expect(screen.getAllByTestId("sheet-unit").map((e) => e.dataset.unitKey)).toEqual([folder.key, urdf.key, spacing.key]);
    expect(within(rowOf(spacing.key)).getByText("spacing 0.30 m in robot.urdf.xacro:42")).toBeInTheDocument();

    await user.click(tab(/Edited/));
    expect(screen.getByTestId("sheet-empty")).toHaveTextContent("No auto answers changed");
  });

  it("shows “edited · auto said X” with undo back to the checker's answer", async () => {
    const user = userEvent.setup();
    const onAnswers = vi.fn();
    render(<Harness onAnswers={onAnswers} />);
    await user.click(screen.getByRole("tab", { name: /Auto — verify/ }));
    await user.click(within(rowOf(spacing.key)).getByText("Yes"));
    expect(rowOf(spacing.key)).toHaveAttribute("data-state", "edited");
    expect(within(rowOf(spacing.key)).getByTestId("edited-note")).toHaveTextContent("edited · auto said No");
    expect(screen.getByRole("tab", { name: /Edited/ })).toHaveTextContent("1");

    await user.click(within(rowOf(spacing.key)).getByRole("button", { name: /Undo/ }));
    expect(rowOf(spacing.key)).toHaveAttribute("data-state", "auto");
    expect(onAnswers).toHaveBeenLastCalledWith(expect.objectContaining({ [spacing.key]: "No" }));
  });

  it("supports 1–9 to pick options and n/p to jump between rows needing input", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("tab", { name: /All/ }));
    const joints = unit("Criterion 3. Joints: both wheels are continuous around the axle");
    const row = rowOf(joints.key);
    fireEvent.focus(within(row).getAllByRole("radio")[0]);
    await user.keyboard("3");
    expect(within(row).getByRole("radio", { name: "2-3 mistakes" })).toBeChecked();
    const frame = () => act(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    await user.keyboard("p");
    await frame();
    const diameter = unit("Wheel diameter is 0.10 m");
    expect(rowOf(diameter.key).contains(document.activeElement)).toBe(true);
    await user.keyboard("1");
    expect(within(rowOf(diameter.key)).getByRole("radio", { name: "Yes" })).toBeChecked();
    // n skips the answered joints row and the optional bonus row; native selects keep their own letter keys.
    await user.keyboard("n");
    await frame();
    expect(rowOf(unit("Visual markers on wheels").key).contains(document.activeElement)).toBe(true);
  });

  it("ignores digit keys while typing a comment", async () => {
    const user = userEvent.setup();
    const onAnswers = vi.fn();
    render(<Harness onAnswers={onAnswers} />);
    await user.click(screen.getByRole("tab", { name: /All/ }));
    const comment = unit("Comments to the student: reasons for losing points, congratulations if deserved");
    await user.type(within(rowOf(comment.key)).getByRole("textbox"), "n1");
    expect(onAnswers).toHaveBeenLastCalledWith(expect.objectContaining({ [comment.key]: "n1" }));
  });

  it("toggles multi-choice options and shows points when asked", async () => {
    const user = userEvent.setup();
    render(<Harness showPoints />);
    await user.click(screen.getByRole("tab", { name: /All/ }));
    const extras = unit("Bonus: extra features present");
    await user.click(within(rowOf(extras.key)).getByText("Caster wheel"));
    await user.click(within(rowOf(extras.key)).getByText("Lidar link"));
    expect(within(rowOf(extras.key)).getByRole("checkbox", { name: /Caster wheel/ })).toBeChecked();
    expect(screen.getByTestId("sheet-points")).toHaveTextContent("2 pts");
  });

  it("renders locked identity fields read-only", () => {
    const grader = unit("Code of the student grading (your student code)");
    render(<Harness lockedKeys={[grader.key]} initial={{ [grader.key]: "900001" }} />);
    fireEvent.click(screen.getByRole("tab", { name: /All/ }));
    const input = within(rowOf(grader.key)).getByRole("textbox");
    expect(input).toHaveValue("900001");
    expect(input).toHaveAttribute("readonly");
    fireEvent.click(screen.getByRole("tab", { name: /Needs you/ }));
    expect(screen.getAllByTestId("sheet-unit").map((e) => e.dataset.unitKey)).not.toContain(grader.key);
  });

  it("S35: a dropdown value the list lacks shows as itself, not as the first option", () => {
    const markers = unit("Visual markers on wheels");
    render(<Harness initial={{ ...complete(), [markers.key]: "256962" }} />);
    fireEvent.click(screen.getByRole("tab", { name: /All/ }));
    const select = within(rowOf(markers.key)).getByRole("combobox") as HTMLSelectElement;
    expect(select.value).toBe("256962");
    expect(select.selectedOptions[0]).toHaveTextContent("256962 — not on this list");
    expect(screen.getByTestId("sheet-submit")).toBeDisabled();
  });
});

describe("GradingSheet — view mode", () => {
  it("is read-only, shows who submitted, and has no filters or submit", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <GradingSheet
        rubric={DEMO_RUBRIC}
        answers={complete()}
        mode="view"
        onChange={onChange}
        submittedInfo={<>Submitted by Grader Alpha · 1 Oct 2026 10:12</>}
      />,
    );
    expect(screen.getByTestId("submitted-info")).toHaveTextContent("Submitted by Grader Alpha · 1 Oct 2026 10:12");
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByTestId("sheet-submit")).toBeNull();
    expect(screen.getAllByTestId("sheet-unit")).toHaveLength(12);
    const radios = screen.getAllByRole("radio");
    expect(radios.every((r) => (r as HTMLInputElement).disabled)).toBe(true);
    await user.click(within(rowOf(folder.key)).getByText("No"));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("GradingSheet — media", () => {
  it("renders images with alt text and click-to-zoom, and videos with controls", async () => {
    const user = userEvent.setup();
    render(<GradingSheet rubric={DEMO_RUBRIC} answers={{}} mode="view" />);
    const img = screen.getByTestId("sheet-image");
    expect(img).toHaveAttribute("src", `/api/media/${DEMO_IMAGE_SHA}`);
    expect(img).toHaveAttribute("alt", expect.stringMatching(/wheel spacing 0.35 m/));
    await user.click(screen.getByRole("button", { name: /Zoom image/ }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Reference: spacing 0.35 m · diameter 0.10 m");
    const video = screen.getByTestId("sheet-video");
    expect(video).toHaveAttribute("controls");
    expect(video).toHaveAttribute("preload", "metadata");
    expect(video).toHaveAttribute("src", `/api/media/${DEMO_VIDEO_SHA}`);
  });

  it("uses a custom media URL and shows a placeholder for missing images", () => {
    const r = structuredClone(DEMO_RUBRIC);
    const block = r.sections[2].items[1];
    block.media = [{ id: "m", kind: "image", mediaId: null, alt: "wheel drawing" }];
    render(<GradingSheet rubric={r} answers={{}} mode="view" mediaUrl={(id) => `/demo/${id}`} />);
    expect(screen.getByTestId("media-missing")).toHaveTextContent("Image missing — “wheel drawing”");
    expect(screen.getByTestId("sheet-video")).toHaveAttribute("src", `/demo/${DEMO_VIDEO_SHA}`);
  });
});

describe("GradingSheet — prototype-named questions", () => {
  it("renders `constructor` / `toString` / `__proto__` questions as unanswered and answers them", async () => {
    const user = userEvent.setup();
    const r: Rubric = withDerivedKeys({
      ...DEMO_RUBRIC,
      sections: [
        {
          id: "s",
          title: "S",
          items: [
            { id: "a", type: "short_text", title: "constructor", key: "", keyNorm: "", required: true },
            { id: "b", type: "single_choice", title: "toString", key: "", keyNorm: "", required: true, options: [{ id: "o", label: "Yes", points: 1 }] },
            { id: "c", type: "long_text", title: "__proto__", key: "", keyNorm: "", required: true },
          ],
        },
      ],
    });
    const onSubmit = vi.fn();
    function Proto() {
      const [answers, setAnswers] = useState<Answers>({});
      return <GradingSheet rubric={r} answers={answers} mode="complete" onChange={setAnswers} onSubmit={onSubmit} />;
    }
    render(<Proto />);
    expect(screen.getByTestId("sheet-progress")).toHaveTextContent("0/3 answered · 3 left");
    await user.type(within(rowOf("constructor")).getByRole("textbox"), "900001");
    await user.click(within(rowOf("toString")).getByText("Yes"));
    await user.type(within(rowOf("__proto__")).getByRole("textbox"), "ok");
    await user.click(screen.getByTestId("sheet-submit"));
    const sent = onSubmit.mock.lastCall![0] as Answers;
    expect(Object.hasOwn(sent, "__proto__")).toBe(true);
    expect(sent).toMatchObject({ constructor: "900001", toString: "Yes" });
  });
});
