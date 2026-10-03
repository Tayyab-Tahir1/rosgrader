import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseForm } from "@/lib/google/form-parser";
import { rubricFromGoogleForm } from "./import-google";
import type { ChoiceItem, GridItem, Rubric } from "./model";
import { carryPoints, diffSheets, isUnchanged, sheetFingerprint } from "./sheet-diff";

const ROOT = path.resolve(process.cwd(), "../..");
const imported = (name = "task-2"): Rubric =>
  rubricFromGoogleForm(parseForm(JSON.parse(readFileSync(path.join(ROOT, "fixtures/forms", `${name}.json`), "utf8")).fbPublicLoadData)).rubric;

const grids = (r: Rubric) => r.sections.flatMap((s) => s.items).filter((i): i is GridItem => i.type === "grid");
const choices = (r: Rubric) => r.sections.flatMap((s) => s.items).filter((i): i is ChoiceItem => i.type === "single_choice" && !i.role);

/** Give every grid row "first column = 2" and every plain choice "first option = 1" (what an admin types in the app). */
function withPoints(r: Rubric): Rubric {
  const next = structuredClone(r);
  for (const g of grids(next)) for (const row of g.rows) row.points = Object.fromEntries(g.columns.map((c, k) => [c.id, k === 0 ? 2 : 0]));
  for (const c of choices(next)) c.options = c.options.map((o, k) => ({ ...o, points: k === 0 ? 1 : 0 }));
  return next;
}

describe("diffSheets", () => {
  it("finds nothing between the same form imported twice, even after points were set in the app", () => {
    const diff = diffSheets(withPoints(imported()), imported());
    expect(diff).toMatchObject({ added: [], removed: [], renamed: [], details: 0 });
  });

  it("lists added, removed and renamed questions, options, grid rows and columns", () => {
    const before = imported();
    const after = structuredClone(before);
    const [g] = grids(after);
    const gridTitle = g.title;
    const oldRow = g.rows[0].label;
    g.rows[0] = { ...g.rows[0], label: "Renamed row" };
    g.rows.pop();
    g.columns.push({ id: "c-new", label: "Maybe" });
    const [c] = choices(after);
    const oldTitle = c.title;
    c.title = "Renamed question";
    c.options = c.options.filter((_, k) => k !== 0);
    after.sections[after.sections.length - 1].items.push({ id: "i-new", type: "short_text", title: "New question", key: "New question", keyNorm: "New question", required: false });

    const diff = diffSheets(before, after);
    expect(diff.added).toEqual(expect.arrayContaining([`question “New question”`, `column “Maybe” in “${gridTitle}”`]));
    expect(diff.removed).toEqual(expect.arrayContaining([expect.stringMatching(/^row “.+” in /), expect.stringMatching(/^option “.+” in “Renamed question”$/)]));
    expect(diff.renamed).toEqual(expect.arrayContaining([`question “${oldTitle}” → “Renamed question”`, `row “${oldRow}” → “Renamed row” in “${gridTitle}”`]));
  });

  it("counts other question changes (required, type, description) as details", () => {
    const after = imported();
    const [c] = choices(after);
    c.required = !c.required;
    expect(diffSheets(imported(), after).details).toBe(1);
  });
});

describe("carryPoints", () => {
  it("copies the app's points onto a re-imported form with the same questions", () => {
    const priced = withPoints(imported());
    const carried = carryPoints(imported(), priced);
    expect(sheetFingerprint(carried)).toBe(sheetFingerprint(priced));
    expect(isUnchanged(priced, carried)).toBe(true);
  });

  it("keeps points of matching options when options are reordered or added, new ones stay 0", () => {
    const priced = withPoints(imported());
    const next = imported();
    const [c] = choices(next);
    const firstLabel = c.options[0].label;
    c.options = [{ id: "o-x", label: "Brand new", points: 0 }, ...c.options.slice().reverse()];
    const carried = carryPoints(next, priced);
    const out = choices(carried)[0].options;
    expect(out.find((o) => o.label === firstLabel)?.points).toBe(1);
    expect(out.find((o) => o.label === "Brand new")?.points).toBe(0);
  });

  it("carries grid points by column label and row", () => {
    const priced = withPoints(imported());
    const next = imported();
    const [g] = grids(next);
    g.columns = [...g.columns].reverse();
    const row = grids(carryPoints(next, priced))[0].rows[0];
    const first = grids(priced)[0].columns[0];
    const col = g.columns.find((c) => c.label === first.label)!;
    expect(row.points[col.id]).toBe(2);
  });

  it("a changed structure is not unchanged", () => {
    const priced = withPoints(imported());
    const next = imported();
    choices(next)[0].title = "Changed";
    expect(isUnchanged(priced, carryPoints(next, priced))).toBe(false);
  });

  it("ignores ids, version, status, task and picture ids in the fingerprint", () => {
    const a = imported();
    const b = { ...structuredClone(a), id: "9", version: 4, status: "published" as const, taskId: 3 };
    expect(sheetFingerprint(a)).toBe(sheetFingerprint(b));
  });
});
