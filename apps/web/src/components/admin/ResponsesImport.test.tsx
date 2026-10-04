// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResponsesImportSummary } from "@/lib/history/responses/summary";
import { ResponsesImport } from "./ResponsesImport";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** jsdom's `new FormData(form)` leaves the chosen file out; copy it in, as a browser would. */
class BrowserLikeFormData extends FormData {
  constructor(form?: HTMLFormElement) {
    super(form);
    const input = form?.querySelector<HTMLInputElement>('input[type="file"]');
    const chosen = input?.files?.[0];
    if (input && chosen) this.set(input.name, chosen);
  }
}

const FP = "b".repeat(64);
const counts = { rows: 5, matched: 3, unmatchedStudent: 1, unmatchedGrader: 1, codeOnly: 1, codeNoEmail: 1, duplicates: 1, noGrade: 1, skipped: 0, create: 3, update: 0, unchanged: 0, remove: 2 };
const samples = {
  unmatchedStudent: ["row 6: student code “199999”"],
  unmatchedGrader: ["row 3: <script>alert(1)</script>"],
  codeOnly: ["row 4: x@example.test — grader code of Grader Bravo, matched by code only — confirm"],
  codeNoEmail: ["row 5: matched Grader Charlie by grader code (no email) — check"],
  duplicates: [],
  noGrade: [],
  skipped: [],
  remove: ["Synthetic Student 01, graded 2026-03-05 12:30 UTC — no longer in the sheet"],
};
const summary = (mode: ResponsesImportSummary["mode"]): ResponsesImportSummary => ({
  mode,
  counts,
  samples,
  unmatchedEmails: mode === "dry-run" ? ["short.alias@example.test"] : [],
  warnings: ["No grade column found in the Numeric tab"],
  ...(mode === "dry-run" ? { fingerprint: FP } : { applied: { created: 3, updated: 0, unchanged: 0, removed: 2 } }),
});
const TARGETS = { users: [{ id: 5, name: "Grader Bravo" }], pending: [{ id: 3, name: "Laura" }] };
const noLink = vi.fn(async () => ({}));
const TASKS = [
  { id: 11, title: "Task 1" },
  { id: 12, title: "Task 2" },
];

async function chooseFile(container: HTMLElement) {
  await userEvent.upload(container.querySelector<HTMLInputElement>('input[type="file"]')!, new File(["synthetic"], "Responses.xlsx"));
}

describe("ResponsesImport", () => {
  it("dry run shows the counts and samples as text; Apply sends the task and the dry run's fingerprint", async () => {
    const fetch = vi.fn(async (_url: string, init: { body: FormData }) => new Response(JSON.stringify(summary(init.body.get("mode") === "apply" ? "apply" : "dry-run")), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("FormData", BrowserLikeFormData);
    const { container } = render(<ResponsesImport disabled={false} tasks={TASKS} targets={TARGETS} link={noLink} />);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /Task/ }), "12");
    await chooseFile(container);
    const apply = screen.getByRole("button", { name: /Apply/ });
    expect(apply).toBeDisabled();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Dry run/ })));
    const shown = screen.getByTestId("responses-summary");
    expect(shown).toHaveTextContent("Dry run — nothing was written.");
    expect(shown).toHaveTextContent("3 matched");
    expect(shown).toHaveTextContent("1 unmatched student");
    expect(shown).toHaveTextContent("1 matched by code only");
    expect(shown).toHaveTextContent("2 to remove");
    expect(shown).toHaveTextContent("1 matched by code (no email)");
    expect(shown).toHaveTextContent("matched Grader Charlie by grader code (no email)");
    expect(shown).toHaveTextContent("matched by code only — confirm");
    expect(shown).toHaveTextContent("no longer in the sheet");
    expect(shown).toHaveTextContent("<script>alert(1)</script>"); // cell text is shown as text, never markup
    expect(container.querySelector("script")).toBeNull();
    expect(fetch.mock.calls[0][0]).toBe("/admin/import-export/responses");

    await act(async () => fireEvent.click(apply));
    const sent = fetch.mock.calls.at(-1)![1].body;
    expect([sent.get("mode"), sent.get("taskId"), sent.get("fingerprint")]).toEqual(["apply", "12", FP]);
    expect(screen.getByTestId("responses-summary")).toHaveTextContent("Applied: 3 new, 0 updated, 0 unchanged, 2 removed");
    expect(apply).toBeDisabled();
  });

  it("changing the task or the file needs a new dry run", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(summary("dry-run")), { status: 200 })));
    vi.stubGlobal("FormData", BrowserLikeFormData);
    const { container } = render(<ResponsesImport disabled={false} tasks={TASKS} targets={TARGETS} link={noLink} />);
    await chooseFile(container);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Dry run/ })));
    expect(screen.getByRole("button", { name: /Apply/ })).toBeEnabled();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /Task/ }), "12");
    expect(screen.getByRole("button", { name: /Apply/ })).toBeDisabled();
    expect(screen.queryByTestId("responses-summary")).toBeNull();
  });

  it("shows the server's error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "The sheet changed since the dry run" }), { status: 409 })));
    vi.stubGlobal("FormData", BrowserLikeFormData);
    const { container } = render(<ResponsesImport disabled={false} tasks={TASKS} targets={TARGETS} link={noLink} />);
    await chooseFile(container);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Dry run/ })));
    expect(screen.getByRole("alert")).toHaveTextContent("The sheet changed since the dry run");
  });

  it("shows the sheet warning once, and offers each unmatched email “This is…”: linking re-runs the dry run", async () => {
    const fetch = vi.fn<(url: string, init: { body: FormData }) => Promise<Response>>(async () => new Response(JSON.stringify(summary("dry-run")), { status: 200 }));
    const link = vi.fn<(prev: object, fd: FormData) => Promise<{ ok: string }>>(async () => ({ ok: "Linked." }));
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("FormData", BrowserLikeFormData);
    const { container } = render(<ResponsesImport disabled={false} tasks={TASKS} targets={TARGETS} link={link} />);
    await chooseFile(container);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Dry run/ })));
    expect(screen.getByTestId("responses-summary")).toHaveTextContent("No grade column found in the Numeric tab");
    const who = screen.getByRole("combobox", { name: "This is… short.alias@example.test" });
    expect([...who.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Choose…", "Grader Bravo", "Laura"]);
    await userEvent.selectOptions(who, "pending:3");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Link short.alias@example.test" })));
    const sent = link.mock.calls[0][1];
    expect([sent.get("email"), sent.get("target")]).toEqual(["short.alias@example.test", "pending:3"]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][1].body.get("mode")).toBe("dry-run");
  });
});
