// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_IMAGE_SHA, DEMO_RUBRIC } from "@/lib/rubrics/demo";
import type { Rubric } from "@/lib/rubrics/model";
import { RubricBuilder, type SaveResult } from "./RubricBuilder";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/**
 * A small draft (the demo sheet's first section, two items): these tests only touch the first item, and rendering
 * the whole demo sheet is CPU-heavy in jsdom — under parallel load it alone could exceed the test timeout.
 */
const draft = (): Rubric => {
  const demo = structuredClone(DEMO_RUBRIC);
  const [first] = demo.sections;
  return { ...demo, status: "draft", sections: [{ ...first, items: first.items.slice(0, 2) }] };
};
const ok = (): Promise<SaveResult> => Promise.resolve({ ok: true, savedAt: new Date().toISOString() });

/**
 * The control a `<label>` with exactly this text points at (htmlFor). Same guarantee as `getByLabelText` — the field
 * is labelled — but linear: on the full demo sheet `getByLabelText` takes seconds in jsdom and timed out under load.
 */
function labelled(root: ParentNode, text: string): HTMLElement {
  const label = [...root.querySelectorAll("label")].find((l) => l.textContent?.trim() === text);
  const control = label?.htmlFor ? document.getElementById(label.htmlFor) : null;
  if (!control) throw new Error(`No control labelled "${text}"`);
  return control;
}

describe("RubricBuilder", () => {
  it("keeps edits made while an upload is in flight", async () => {
    vi.useFakeTimers();
    let finish: (v: { id: string; kind: "image" }) => void = () => {};
    const upload = vi.fn(() => new Promise<{ id: string; kind: "image" }>((r) => (finish = r)));
    const onSave = vi.fn<(content: Rubric) => Promise<SaveResult>>(ok);
    render(<RubricBuilder initial={draft()} editable onSave={onSave} upload={upload} autosaveMs={10} />);
    const item = screen.getAllByTestId("item-editor")[0];
    const file = new File([new Uint8Array([1])], "x.png", { type: "image/png" });
    fireEvent.change(within(item).getByTestId("media-upload-input"), { target: { files: [file] } });
    fireEvent.change(labelled(item, "Question"), { target: { value: "Edited during upload" } });
    await act(async () => finish({ id: DEMO_IMAGE_SHA, kind: "image" }));
    expect(labelled(item, "Question")).toHaveValue("Edited during upload");
    expect(within(item).getAllByTestId("media-editor-row")).toHaveLength(1);
    // the autosave debounce, advanced explicitly instead of waited for in real time
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(onSave).toHaveBeenCalled();
    const saved = onSave.mock.lastCall![0];
    expect(saved.sections[0].items[0]).toMatchObject({ title: "Edited during upload", media: [expect.objectContaining({ mediaId: DEMO_IMAGE_SHA })] });
  });

  it("does not autosave just because the host re-rendered with a new onSave function", async () => {
    vi.useFakeTimers();
    const first = vi.fn(ok);
    const { rerender } = render(<RubricBuilder initial={draft()} editable onSave={first} autosaveMs={10} />);
    const second = vi.fn(ok);
    rerender(<RubricBuilder initial={draft()} editable onSave={second} autosaveMs={10} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
  });

  it("is read-only while publishing, so no edit can race the frozen version", async () => {
    let done: (v: string | null) => void = () => {};
    const onPublish = vi.fn(() => new Promise<string | null>((r) => (done = r)));
    const { container } = render(<RubricBuilder initial={draft()} editable onSave={ok} onPublish={onPublish} autosaveMs={10} />);
    // publish awaits only promises (the pending save, then onPublish): act settles them, no timer is involved
    await act(async () => {
      fireEvent.click(screen.getByTestId("publish"));
    });
    expect(onPublish).toHaveBeenCalledTimes(1);
    expect(labelled(container, "Sheet title")).toBeDisabled();
    await act(async () => done(null));
    expect(labelled(container, "Sheet title")).toBeEnabled();
  });
});

describe("RubricBuilder points entry", () => {
  const gridSheet = (): Rubric => ({
    id: "1",
    title: "Loaded from a form",
    description: "",
    version: 1,
    status: "draft",
    source: "google_form",
    sections: [
      {
        id: "s-1",
        title: "Criteria",
        items: [
          {
            id: "i-1",
            type: "grid",
            title: "Criterion 1",
            columns: [
              { id: "c-0", label: "Yes" },
              { id: "c-1", label: "No" },
            ],
            rows: ["Builds", "Runs", "Documented"].map((label, i) => ({ id: `r-${i}`, label, key: `Criterion 1 [${label}]`, keyNorm: `Criterion 1 [${label}]`, required: true, points: {} })),
          },
        ],
      },
    ],
  });

  it("starts with “No points yet”, and Yes = +x quick fill updates the maximum", () => {
    render(<RubricBuilder initial={gridSheet()} editable onSave={ok} autosaveMs={60_000} />);
    expect(screen.getByTestId("sheet-max")).toHaveTextContent("No points yet");
    const fill = screen.getByTestId("quick-fill");
    fireEvent.change(labelled(fill, "Quick fill: “Yes” ="), { target: { value: "2" } });
    fireEvent.click(within(fill).getByRole("button", { name: "Fill" }));
    expect(screen.getByTestId("sheet-max")).toHaveTextContent("Maximum 6 points");
    expect(screen.getByRole("spinbutton", { name: "Row 2 points for Yes" })).toHaveValue(2);
    expect(screen.getByRole("spinbutton", { name: "Row 2 points for No" })).toHaveValue(0);
  });

  it("clamps typed points to the allowed range (−1000…1000)", () => {
    render(<RubricBuilder initial={gridSheet()} editable onSave={ok} autosaveMs={60_000} />);
    const field = screen.getByRole("spinbutton", { name: "Row 1 points for Yes" });
    fireEvent.change(field, { target: { value: "5000" } });
    expect(field).toHaveValue(1000);
    fireEvent.change(field, { target: { value: "-99999" } });
    expect(field).toHaveValue(-1000);
  });

  it("Enter jumps from one points field to the next", () => {
    render(<RubricBuilder initial={gridSheet()} editable onSave={ok} autosaveMs={60_000} />);
    const first = screen.getByRole("spinbutton", { name: "Row 1 points for Yes" });
    first.focus();
    fireEvent.keyDown(first, { key: "Enter" });
    expect(screen.getByRole("spinbutton", { name: "Row 1 points for No" })).toHaveFocus();
  });
});

describe("RubricBuilder reordering", () => {
  const titles = () => screen.getAllByTestId("item-editor").map((i) => i.getAttribute("aria-label"));

  it("Move item up / down and Alt+↑ / Alt+↓ inside an item reorder it the same way", () => {
    render(<RubricBuilder initial={draft()} editable onSave={ok} autosaveMs={60_000} />);
    const [a, b] = titles();
    expect(a).not.toBe(b);
    const second = () => screen.getAllByTestId("item-editor")[1];
    fireEvent.click(within(second()).getByRole("button", { name: "Move item up" }));
    expect(titles()).toEqual([b, a]);
    fireEvent.keyDown(labelled(screen.getAllByTestId("item-editor")[0], "Question"), { key: "ArrowDown", altKey: true });
    expect(titles()).toEqual([a, b]);
    fireEvent.keyDown(labelled(second(), "Question"), { key: "ArrowUp", altKey: true });
    expect(titles()).toEqual([b, a]);
    // without Alt the arrows stay with the text field
    fireEvent.keyDown(labelled(second(), "Question"), { key: "ArrowUp" });
    expect(titles()).toEqual([b, a]);
  });
});
