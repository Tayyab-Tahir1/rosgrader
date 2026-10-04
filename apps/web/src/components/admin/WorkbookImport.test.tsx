// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImportSummary } from "@/lib/excel/summary";
import { WorkbookImport } from "./WorkbookImport";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/**
 * jsdom builds `new FormData(form)` from the input's internal file list, which `userEvent.upload` does not fill (it
 * gets an empty file), so the shim copies the chosen file in, as a browser would.
 */
class BrowserLikeFormData extends FormData {
  constructor(form?: HTMLFormElement) {
    super(form);
    const input = form?.querySelector<HTMLInputElement>('input[type="file"]');
    const chosen = input?.files?.[0];
    if (input && chosen) this.set(input.name, chosen);
  }
}

const FP = "a".repeat(64);
const summary = (mode: ImportSummary["mode"]): ImportSummary => ({
  mode,
  ...(mode === "dry-run" ? { fingerprint: FP } : {}),
  matchedStudents: 1,
  unmatched: [],
  tolerant: [],
  unknownTaskSheets: [],
  graders: [],
  codes: [],
  allocations: [],
  marks: [],
  pending: [],
  retired: [],
  reclaims: [],
  overviewMismatches: [],
  warnings: [],
});

describe("WorkbookImport", () => {
  it("toggling Replace invalidates the dry run: Apply waits for a new one, and sends the dry run's choice", async () => {
    const fetch = vi.fn(async (_url: string, init: { body: FormData }) => {
      const mode = init.body.get("mode") === "apply" ? "apply" : "dry-run";
      return new Response(JSON.stringify(summary(mode)), { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("FormData", BrowserLikeFormData);
    const { container } = render(<WorkbookImport disabled={false} courseId={7} />);
    const file = new File(["synthetic"], "Grading.xlsx");
    await userEvent.upload(container.querySelector<HTMLInputElement>('input[type="file"]')!, file);
    const apply = screen.getByRole("button", { name: /Apply/ });
    const replace = screen.getByRole("checkbox", { name: /Replace app allocations/ });

    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Dry run/ })));
    expect(apply).toBeEnabled();

    await act(async () => fireEvent.click(replace));
    expect(apply).toBeDisabled();
    expect(screen.queryByTestId("import-summary")).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Dry run/ })));
    expect(apply).toBeEnabled();
    await act(async () => fireEvent.click(apply));
    const sent = fetch.mock.calls.at(-1)![1].body;
    expect(sent.get("mode")).toBe("apply");
    expect(sent.get("overwrite")).toBe("on");
    expect(sent.get("dryRunOverwrite")).toBe("on");
    expect(sent.get("fingerprint")).toBe(FP);
  });

  it("drops a dry-run response that arrives after the file or Replace changed", async () => {
    let reply: (r: Response) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => (reply = r))));
    vi.stubGlobal("FormData", BrowserLikeFormData);
    const { container } = render(<WorkbookImport disabled={false} courseId={7} />);
    await userEvent.upload(container.querySelector<HTMLInputElement>('input[type="file"]')!, new File(["synthetic"], "Grading.xlsx"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Dry run/ })));
    // Replace toggled while that dry run is still in flight
    await act(async () => fireEvent.click(screen.getByRole("checkbox", { name: /Replace app allocations/ })));
    await act(async () => reply(new Response(JSON.stringify(summary("dry-run")), { status: 200 })));
    expect(screen.queryByTestId("import-summary")).toBeNull();
    expect(screen.getByRole("button", { name: /Apply/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Dry run/ })).toBeEnabled();
  });

  it("always shows an Apply's outcome, even when the file or Replace changed while it ran (the server has written)", async () => {
    let reply: (r: Response) => void = () => {};
    const fetch = vi.fn(async (_url: string, init: { body: FormData }) =>
      init.body.get("mode") === "apply" ? new Promise<Response>((r) => (reply = r)) : new Response(JSON.stringify(summary("dry-run")), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("FormData", BrowserLikeFormData);
    const { container } = render(<WorkbookImport disabled={false} courseId={7} />);
    await userEvent.upload(container.querySelector<HTMLInputElement>('input[type="file"]')!, new File(["synthetic"], "Grading.xlsx"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Dry run/ })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Apply/ })));
    // Replace toggled while the Apply is in flight
    await act(async () => fireEvent.click(screen.getByRole("checkbox", { name: /Replace app allocations/ })));
    const applied = { ...summary("apply"), applied: { codes: 1, allocations: 2, marks: 3, pending: 0, retired: 0 } };
    await act(async () => reply(new Response(JSON.stringify(applied), { status: 200 })));
    expect(screen.getByTestId("import-summary")).toHaveTextContent("Applied: 1 codes, 2 allocations, 3 done marks");
    // and the dry run it used is spent: another Apply needs a new dry run
    expect(screen.getByRole("button", { name: /Apply/ })).toBeDisabled();
  });

  it("always shows an Apply's error, even when the file changed while it ran", async () => {
    let reply: (r: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: FormData }) =>
        init.body.get("mode") === "apply" ? new Promise<Response>((r) => (reply = r)) : new Response(JSON.stringify(summary("dry-run")), { status: 200 }),
      ),
    );
    vi.stubGlobal("FormData", BrowserLikeFormData);
    const { container } = render(<WorkbookImport disabled={false} courseId={7} />);
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(input, new File(["synthetic"], "Grading.xlsx"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Dry run/ })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Apply/ })));
    await userEvent.upload(input, new File(["other"], "Other.xlsx"));
    await act(async () => reply(new Response(JSON.stringify({ error: "The workbook changed since the dry run" }), { status: 409 })));
    expect(screen.getByRole("alert")).toHaveTextContent("The workbook changed since the dry run");
  });
});
