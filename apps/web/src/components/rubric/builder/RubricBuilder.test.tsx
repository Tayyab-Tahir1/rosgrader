// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_IMAGE_SHA, DEMO_RUBRIC } from "@/lib/rubrics/demo";
import type { Rubric } from "@/lib/rubrics/model";
import { RubricBuilder, type SaveResult } from "./RubricBuilder";

afterEach(cleanup);

const draft = (): Rubric => ({ ...structuredClone(DEMO_RUBRIC), status: "draft" });
const ok = (): Promise<SaveResult> => Promise.resolve({ ok: true, savedAt: new Date().toISOString() });

describe("RubricBuilder", () => {
  it("keeps edits made while an upload is in flight", async () => {
    let finish: (v: { id: string; kind: "image" }) => void = () => {};
    const upload = vi.fn(() => new Promise<{ id: string; kind: "image" }>((r) => (finish = r)));
    const onSave = vi.fn<(content: Rubric) => Promise<SaveResult>>(ok);
    render(<RubricBuilder initial={draft()} editable onSave={onSave} upload={upload} autosaveMs={10} />);
    const item = screen.getAllByTestId("item-editor")[0];
    const file = new File([new Uint8Array([1])], "x.png", { type: "image/png" });
    fireEvent.change(within(item).getByTestId("media-upload-input"), { target: { files: [file] } });
    fireEvent.change(within(item).getByLabelText("Question"), { target: { value: "Edited during upload" } });
    await act(async () => finish({ id: DEMO_IMAGE_SHA, kind: "image" }));
    expect(within(item).getByLabelText("Question")).toHaveValue("Edited during upload");
    expect(within(item).getAllByTestId("media-editor-row")).toHaveLength(1);
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ sections: expect.anything() })));
    const saved = onSave.mock.lastCall![0];
    expect(saved.sections[0].items[0]).toMatchObject({ title: "Edited during upload", media: [expect.objectContaining({ mediaId: DEMO_IMAGE_SHA })] });
  });

  it("does not autosave just because the host re-rendered with a new onSave function", async () => {
    const first = vi.fn(ok);
    const { rerender } = render(<RubricBuilder initial={draft()} editable onSave={first} autosaveMs={10} />);
    const second = vi.fn(ok);
    rerender(<RubricBuilder initial={draft()} editable onSave={second} autosaveMs={10} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
  });

  it("is read-only while publishing, so no edit can race the frozen version", async () => {
    let done: (v: string | null) => void = () => {};
    const onPublish = vi.fn(() => new Promise<string | null>((r) => (done = r)));
    render(<RubricBuilder initial={draft()} editable onSave={ok} onPublish={onPublish} autosaveMs={10} />);
    fireEvent.click(screen.getByTestId("publish"));
    await waitFor(() => expect(onPublish).toHaveBeenCalled());
    expect(screen.getByLabelText("Sheet title")).toBeDisabled();
    await act(async () => done(null));
  });
});
