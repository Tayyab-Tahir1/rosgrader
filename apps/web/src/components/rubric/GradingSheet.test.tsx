// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

describe("S44: the Student row holds the student's code from the system, on the list or not", () => {
  // the demo sheet with its Student item as a dropdown of codes (like the Task 3.2 and 4.1 forms); synthetic codes
  const withStudentList: Rubric = withDerivedKeys({
    ...DEMO_RUBRIC,
    sections: DEMO_RUBRIC.sections.map((sec) => ({
      ...sec,
      items: sec.items.map((i) =>
        "role" in i && i.role === "student_code"
          ? { ...i, type: "dropdown" as const, options: ["910001", "910002"].map((label, n) => ({ id: `s${n}`, label, points: 0 })) }
          : i,
      ),
    })),
  } as Rubric);
  const studentKey = unitsOf(withStudentList).find((u) => u.role === "student_code")!.key;

  const input = () => within(rowOf(studentKey)).getByTestId("student-code-input") as HTMLInputElement;
  const note = () => within(rowOf(studentKey)).getByTestId("student-code-note");

  it("a code the form's list lacks shows as the student's own and doesn't block Submit", () => {
    render(<Harness rubric={withStudentList} studentCode={{ recorded: "999998" }} initial={{ ...complete(withStudentList), [studentKey]: "999998" }} onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /All/ }));
    expect(input().value).toBe("999998");
    expect(note()).toHaveTextContent("From the student's record — not on the form's list, which is fine.");
    expect(screen.queryByText("Some answers don't match the sheet's options")).toBeNull();
    expect(screen.getByTestId("sheet-submit")).toBeEnabled();
  });

  it("the grader can correct the code, go back to the record's, and is told a code is six digits", async () => {
    const user = userEvent.setup();
    const onAnswers = vi.fn();
    render(<Harness rubric={withStudentList} studentCode={{ recorded: "999998" }} initial={{ ...complete(withStudentList), [studentKey]: "999998" }} onAnswers={onAnswers} onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /All/ }));
    await user.clear(input());
    await user.type(input(), "999997");
    expect(onAnswers).toHaveBeenLastCalledWith(expect.objectContaining({ [studentKey]: "999997" }));
    expect(note()).toHaveTextContent("Changed from the student's record (999998).");
    expect(screen.getByTestId("sheet-submit")).toBeEnabled();

    await user.type(input(), "x");
    expect(note()).toHaveTextContent("A student code is six digits.");
    expect(input()).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("sheet-submit")).toBeDisabled();

    await user.click(within(rowOf(studentKey)).getByTestId("student-code-use-record"));
    expect(input().value).toBe("999998");
    expect(screen.getByTestId("sheet-submit")).toBeEnabled();
  });

  it("with no code on record the grader types it or gets it from Moodle", async () => {
    const user = userEvent.setup();
    const lookup = vi.fn(async () => ({ code: "999996" }));
    const answers = complete(withStudentList);
    delete answers[studentKey];
    render(<Harness rubric={withStudentList} studentCode={{ recorded: null, lookup }} initial={answers} onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /All/ }));
    expect(note()).toHaveTextContent("No code on record for this student — type it.");
    expect(screen.getByTestId("sheet-submit")).toBeDisabled();

    await user.click(within(rowOf(studentKey)).getByTestId("student-code-moodle"));
    expect(lookup).toHaveBeenCalledOnce();
    await waitFor(() => expect(within(rowOf(studentKey)).getByTestId("student-code-lookup-note")).toHaveTextContent("Found in Moodle (the student's ID number): 999996."));
    expect(input().value).toBe("999996");
    expect(input()).toHaveFocus();
    expect(note()).toHaveTextContent("Typed by you (no code on record).");
    expect(screen.getByTestId("sheet-submit")).toBeEnabled();
  });

  it("says why when Moodle has no code, and leaves the field for the grader", async () => {
    const user = userEvent.setup();
    const lookup = vi.fn(async () => ({ error: "Moodle has no code for this student. Type it in the Student field." }));
    const answers = complete(withStudentList);
    delete answers[studentKey];
    render(<Harness rubric={withStudentList} studentCode={{ recorded: null, lookup }} initial={answers} onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /All/ }));
    await user.click(within(rowOf(studentKey)).getByTestId("student-code-moodle"));
    await waitFor(() => expect(within(rowOf(studentKey)).getByTestId("student-code-lookup-note")).toHaveTextContent("Moodle has no code for this student. Type it in the Student field."));
    expect(input().value).toBe("");
    await user.type(input(), "999995");
    expect(screen.getByTestId("sheet-submit")).toBeEnabled();
  });

  it("with no code on record the row stays under Needs you while it is typed or found (it never vanishes)", async () => {
    const user = userEvent.setup();
    let found: (r: { code: string; from: "files" }) => void = () => {};
    const lookup = vi.fn(() => new Promise<{ code: string; from: "files" }>((resolve) => (found = resolve)));
    // a row only the grader answers (no checker answer): it is under Needs you too
    const other = unitsOf(withStudentList).find((u) => !u.role && u.required && u.options.length > 1 && u.kind !== "multi_choice" && !(u.key in AUTO))!;
    const answers = complete(withStudentList);
    delete answers[studentKey];
    delete answers[other.key];
    render(<Harness rubric={withStudentList} studentCode={{ recorded: null, lookup }} initial={answers} onSubmit={vi.fn()} />);
    expect(screen.getByRole("tab", { name: /Needs you/ })).toHaveAttribute("aria-selected", "true");
    await user.type(input(), "9");
    expect(input()).toHaveValue("9");
    expect(input()).toHaveFocus();
    await user.clear(input());

    // a slow lookup: the grader answers another row meanwhile, and the code lands without undoing it
    await user.click(within(rowOf(studentKey)).getByTestId("student-code-moodle"));
    const otherOption = within(rowOf(other.key)).getAllByRole("radio")[0];
    await user.click(otherOption);
    expect(otherOption).toBeChecked();
    await act(async () => found({ code: "999995", from: "files" }));
    expect(input()).toHaveValue("999995");
    expect(within(rowOf(other.key)).getAllByRole("radio")[0]).toBeChecked();
    expect(within(rowOf(studentKey)).getByTestId("student-code-lookup-note")).toHaveTextContent("Found in the student's submitted ias0220_ file name: 999995.");
  });

  it("a pasted code with spaces around it is fine; letters after the record's code offer it back", async () => {
    const user = userEvent.setup();
    render(<Harness rubric={withStudentList} studentCode={{ recorded: "999998" }} initial={{ ...complete(withStudentList), [studentKey]: "999998" }} onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /All/ }));
    await user.clear(input());
    await user.paste(" 999997 ");
    expect(note()).toHaveTextContent("Changed from the student's record (999998).");
    expect(screen.getByTestId("sheet-submit")).toBeEnabled();
    await user.clear(input());
    await user.type(input(), "999998x");
    expect(note()).toHaveTextContent("A student code is six digits.");
    expect(within(rowOf(studentKey)).getByRole("button", { name: "Use the code on the student's record, 999998" })).toBeInTheDocument();
  });

  it("the record's own code is never flagged, whatever its shape", () => {
    render(<Harness rubric={withStudentList} studentCode={{ recorded: "9000011" }} initial={{ ...complete(withStudentList), [studentKey]: "9000011" }} onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /All/ }));
    expect(note()).toHaveTextContent("From the student's record");
    expect(input()).not.toHaveAttribute("aria-invalid");
  });

  it("without the assist (a submitted grade, a reviewer) the Student row stays a read-only answer", () => {
    render(<Harness rubric={withStudentList} lockedKeys={[studentKey]} initial={{ ...complete(withStudentList), [studentKey]: "999998" }} onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /All/ }));
    expect(within(rowOf(studentKey)).queryByTestId("student-code-input")).toBeNull();
    const select = within(rowOf(studentKey)).getByRole("combobox") as HTMLSelectElement;
    expect(select.selectedOptions[0]).toHaveTextContent("999998 — not on the form's list");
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
