// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiHostConfig, AiPanelResult } from "@/components/ai/types";
import { DEMO_RUBRIC } from "@/lib/rubrics/demo";
import { unitsOf } from "@/lib/rubrics/model";
import { type AutoAnswers, seedAnswers } from "@/lib/rubrics/sheet";
import { SheetHost, type SheetHostProps } from "./SheetHost";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/components/ai/actions", () => ({ quickSetupAiKeyAction: vi.fn() }));

afterEach(cleanup);

const units = unitsOf(DEMO_RUBRIC);
const byRow = (row: string) => units.find((u) => u.row === row)!;
const folder = byRow("The package folder is named ias0220_xxxxxx");
const spacing = byRow("Wheel spacing is 0.35 m");
const diameter = byRow("Wheel diameter is 0.10 m");
const AUTO: AutoAnswers = {
  [folder.key]: { answer: "Yes", confidence: 0.95 },
  [spacing.key]: { answer: "No", confidence: 0.7 },
};

const RUN: AiPanelResult = {
  suggestions: [
    { key: folder.key, title: "folder", option: "Yes", confidence: 0.9, reason: "folder matches" },
    { key: spacing.key, title: "spacing", option: "Yes", confidence: 0.8, reason: "urdf:42 gives 0.35" },
    { key: diameter.key, title: "diameter", option: "No", confidence: 0.75, reason: "radius 0.04" },
  ],
  provider: "gemini",
  model: "m",
  rejected: 0,
  notes: [],
  ranAt: "2026-10-08T09:00:00.000Z",
};

function host(ai: Partial<AiHostConfig>, saveDraft = vi.fn<SheetHostProps["saveDraft"]>(async () => ({ ok: true }))) {
  const request = vi.fn(async () => RUN);
  const props: SheetHostProps = {
    rubric: DEMO_RUBRIC,
    versionId: 1,
    initialAnswers: seedAnswers(DEMO_RUBRIC, AUTO),
    initialLayout: "full",
    autoAnswers: AUTO,
    lockedKeys: [],
    mode: "complete",
    canResubmit: false,
    toSheet: false,
    nextHref: null,
    commentSnippets: [],
    saveDraft,
    submit: vi.fn(async () => ({ ok: true })),
    ai: { hasKey: true, vision: false, ready: true, hadDraft: false, kept: null, request, ...ai },
  };
  render(<SheetHost {...props} />);
  // the sheet opens on "Needs you"; the checker's rows are under All
  fireEvent.click(screen.getByRole("tab", { name: /^All/ }));
  return { request: (props.ai!.request as typeof request) ?? request, saveDraft };
}

const rowOf = (key: string) => screen.getAllByTestId("sheet-unit").find((e) => e.dataset.unitKey === key)!;

describe("S40: the AI check on the grading sheet", () => {
  it("runs once on the first open (no screenshots), fills the row that needs the grader, replaces a confident disagreement and saves the draft", async () => {
    const { request, saveDraft } = host({});
    await waitFor(() => expect(within(rowOf(diameter.key)).getByRole("radio", { name: /^No/ })).toBeChecked());
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({ screenshots: false, automatic: true });
    expect(within(rowOf(spacing.key)).getByRole("radio", { name: /^Yes/ })).toBeChecked();
    expect(within(rowOf(spacing.key)).getByTestId("ai-changed-note")).toHaveTextContent("AI changed this · checker said No");
    expect(within(rowOf(folder.key)).getByTestId("ai-agrees")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("ai-status")).toHaveTextContent("filled 1 row · changed 1 checker answer · agrees with the checker on 1"));
    expect(screen.getByTestId("ai-suggest")).toHaveTextContent("Run again");
    await waitFor(() => expect(saveDraft).toHaveBeenCalled(), { timeout: 3000 });
    expect(saveDraft.mock.calls.at(-1)![0]).toMatchObject({ [diameter.key]: "No", [spacing.key]: "Yes" });
  });

  it("a kept run is shown again without asking: without a saved draft the sheet comes out as on the first open", () => {
    const { request } = host({ kept: RUN });
    expect(within(rowOf(diameter.key)).getByRole("radio", { name: /^No/ })).toBeChecked();
    expect(within(rowOf(spacing.key)).getByRole("radio", { name: /^Yes/ })).toBeChecked();
    expect(request).not.toHaveBeenCalled();
  });

  it("after a saved draft, a row holding the checker's answer may be the grader's: only empty rows are filled, the rest is a click away", async () => {
    const user = userEvent.setup();
    const { request } = host({ kept: RUN, hadDraft: true });
    expect(within(rowOf(diameter.key)).getByRole("radio", { name: /^No/ })).toBeChecked();
    expect(within(rowOf(spacing.key)).getByRole("radio", { name: /^No/ })).toBeChecked();
    const note = within(rowOf(spacing.key)).getByTestId("ai-disagrees");
    expect(note).toHaveTextContent("AI disagrees: Yes · 80%");
    expect(within(screen.getByTestId("ai-panel")).getAllByTestId("ai-suggestion")).toHaveLength(1);
    await user.click(within(rowOf(spacing.key)).getByTestId("ai-use"));
    expect(within(rowOf(spacing.key)).getByRole("radio", { name: /^Yes/ })).toBeChecked();
    expect(within(screen.getByTestId("ai-panel")).queryAllByTestId("ai-suggestion")).toHaveLength(0);
    expect(request).not.toHaveBeenCalled();
  });

  it("Run again is the grader's own run; it never overwrites an answer the grader chose, even the checker's", async () => {
    const user = userEvent.setup();
    const { request } = host({ kept: RUN });
    await user.click(within(rowOf(diameter.key)).getByRole("radio", { name: /^Yes/ }));
    // Undo puts the checker's answer back: that is now the grader's choice too
    await user.click(within(rowOf(spacing.key)).getByRole("button", { name: /Undo/ }));
    await user.click(screen.getByTestId("ai-suggest"));
    await waitFor(() => expect(request).toHaveBeenCalledWith({ screenshots: false, automatic: false }));
    await waitFor(() => expect(screen.getByTestId("ai-suggest")).toHaveTextContent("Run again"));
    expect(within(rowOf(diameter.key)).getByRole("radio", { name: /^Yes/ })).toBeChecked();
    expect(within(rowOf(diameter.key)).getByTestId("ai-disagrees")).toHaveTextContent("AI suggests: No");
    expect(within(rowOf(spacing.key)).getByRole("radio", { name: /^No/ })).toBeChecked();
  });

  it("while it runs: a spinner in the panel and \"AI checking…\" on the rows it may change; then a note that the answers are in", async () => {
    const user = userEvent.setup();
    let land!: (r: AiPanelResult) => void;
    const request = vi.fn(() => new Promise<AiPanelResult>((r) => (land = r)));
    host({ request });
    await waitFor(() => expect(screen.getByTestId("ai-spinner")).toBeInTheDocument());
    expect(screen.getByTestId("ai-status")).toHaveTextContent("Checking the rows with your AI key…");
    for (const key of [folder.key, spacing.key, diameter.key]) expect(within(rowOf(key)).getByTestId("ai-checking")).toHaveTextContent("AI checking…");
    // a row the grader sets meanwhile won't change, so it loses its tag
    await user.click(within(rowOf(diameter.key)).getByRole("radio", { name: /^Yes/ }));
    expect(within(rowOf(diameter.key)).queryByTestId("ai-checking")).toBeNull();
    land(RUN);
    await waitFor(() => expect(screen.getByTestId("ai-landed")).toHaveTextContent("AI answers are in: changed 1 checker answer · agrees with the checker on 1 · 1 not used (see below)."));
    expect(screen.queryAllByTestId("ai-checking")).toHaveLength(0);
    expect(screen.queryByTestId("ai-spinner")).toBeNull();
    expect(within(rowOf(diameter.key)).getByRole("radio", { name: /^Yes/ })).toBeChecked();
    await user.click(screen.getByTestId("ai-landed-close"));
    expect(screen.queryByTestId("ai-landed")).toBeNull();
  });

  it("after the AI's fill is saved, a new change clears \"Draft saved\" until it is saved too", async () => {
    const user = userEvent.setup();
    host({});
    await waitFor(() => expect(screen.getByTestId("draft-state")).toHaveTextContent("Draft saved"));
    await user.click(within(rowOf(folder.key)).getByRole("radio", { name: /^No/ }));
    expect(screen.getByTestId("draft-state")).toHaveTextContent("");
    await waitFor(() => expect(screen.getByTestId("draft-state")).toHaveTextContent("Draft saved"), { timeout: 3000 });
  });

  it("a kept run shown again brings no \"answers are in\" note", () => {
    host({ kept: RUN });
    expect(screen.getByTestId("ai-result")).toBeInTheDocument();
    expect(screen.queryByTestId("ai-landed")).toBeNull();
  });

  it("a request that fails on the way is shown, not thrown", async () => {
    const request = vi.fn(async (): Promise<AiPanelResult> => {
      throw new Error("network");
    });
    host({ request });
    await waitFor(() => expect(screen.getByTestId("ai-error")).toHaveTextContent("could not reach the server"));
  });

  it("waits for the analysis, never runs without a key, and offers screenshots only on a rerun with a vision model", async () => {
    expect(host({ ready: false }).request).not.toHaveBeenCalled();
    expect(screen.getByTestId("ai-status")).toHaveTextContent("Starts once the analysis is ready.");
    cleanup();
    expect(host({ hasKey: false }).request).not.toHaveBeenCalled();
    expect(screen.getByTestId("quick-key-setup")).toBeInTheDocument();
    cleanup();
    host({ vision: true, kept: RUN });
    expect(screen.getByTestId("ai-suggest-shots")).toHaveTextContent("Run again with screenshots");
  });

  it("an error is shown and the sheet is left as it was", async () => {
    const request = vi.fn(async (): Promise<AiPanelResult> => ({ error: "The provider rejected the key." }));
    host({ request });
    await waitFor(() => expect(screen.getByTestId("ai-error")).toHaveTextContent("rejected the key"));
    expect(within(rowOf(diameter.key)).getByRole("radio", { name: /^No/ })).not.toBeChecked();
    expect(within(rowOf(spacing.key)).getByRole("radio", { name: /^No/ })).toBeChecked();
  });
});
