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

const summary = (mode: ImportSummary["mode"]): ImportSummary => ({
  mode,
  matchedStudents: 1,
  unmatched: [],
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
  });
});
