import { describe, expect, it } from "vitest";
import {
  addColumn,
  addItem,
  addRow,
  addSection,
  duplicateItem,
  move,
  moveItem,
  moveSection,
  newItem,
  removeColumn,
  removeItem,
  quickFillGrid,
  updateItem,
} from "./builder-ops";
import { DEMO_RUBRIC } from "./demo";
import { lintRubric } from "./lint";
import { type GridItem, ITEM_TYPES, itemSchema, type Rubric, unitsOf, withDerivedKeys } from "./model";

const r0: Rubric = { ...structuredClone(DEMO_RUBRIC), status: "draft" };

describe("builder operations", () => {
  it("creates a schema-valid template for every item type", () => {
    for (const type of ITEM_TYPES) expect(itemSchema.safeParse(newItem(type)).success).toBe(true);
  });

  it("moves elements within bounds", () => {
    expect(move([1, 2, 3, 4], 0, 2)).toEqual([2, 3, 1, 4]);
    expect(move([1, 2, 3], 2, 0)).toEqual([3, 1, 2]);
    expect(move([1, 2, 3], 1, 99)).toEqual([1, 3, 2]);
    expect(move([1, 2, 3], 5, 0)).toEqual([1, 2, 3]);
  });

  it("adds, reorders and removes sections and items", () => {
    let r = addSection(r0);
    const newSection = r.sections.at(-1)!;
    const { rubric, itemId } = addItem(r, newSection.id, "single_choice");
    r = rubric;
    expect(r.sections.at(-1)!.items.map((i) => i.id)).toEqual([itemId]);
    r = moveSection(r, r.sections.length - 1, 0);
    expect(r.sections[0].id).toBe(newSection.id);
    r = removeItem(r, newSection.id, itemId);
    expect(r.sections[0].items).toEqual([]);
    expect(r0.sections).toHaveLength(DEMO_RUBRIC.sections.length);
  });

  it("drags an item across sections", () => {
    const from = r0.sections[1];
    const to = r0.sections[2];
    const r = moveItem(r0, { sectionId: from.id, itemId: from.items[0].id }, { sectionId: to.id, index: 1 });
    expect(r.sections[1].items).toHaveLength(0);
    expect(r.sections[2].items[1].id).toBe(from.items[0].id);
  });

  it("duplicates an item with fresh ids, keeping per-column points", () => {
    const section = r0.sections[1];
    const r = withDerivedKeys(duplicateItem(r0, section.id, section.items[0].id));
    const [orig, copy] = r.sections[1].items as GridItem[];
    expect(copy.id).not.toBe(orig.id);
    expect(copy.columns.map((c) => c.id)).not.toEqual(orig.columns.map((c) => c.id));
    expect(copy.rows.map((row) => copy.columns.map((c) => row.points[c.id]))).toEqual(orig.rows.map((row) => orig.columns.map((c) => row.points[c.id])));
    expect(lintRubric(r).filter((i) => i.code === "duplicate_key")).toEqual([]);
  });

  it("edits grid columns and rows, dropping points of removed columns", () => {
    const section = r0.sections[3 - 1];
    const grid = section.items.find((i) => i.type === "grid") as GridItem;
    let g = addColumn(grid, "Partly");
    g = addRow(g, "Axle height is 0.05 m");
    expect(g.rows.at(-1)!.points).toEqual({ [g.columns[0].id]: 1, [g.columns[1].id]: 0, [g.columns[2].id]: 0 });
    g = removeColumn(g, g.columns[0].id);
    expect(g.rows.every((row) => !(grid.columns[0].id in row.points))).toBe(true);
    const r = withDerivedKeys(updateItem(r0, section.id, grid.id, () => g));
    expect(unitsOf(r).find((u) => u.row === "Axle height is 0.05 m")?.key).toBe(`${grid.title} [Axle height is 0.05 m]`);
  });
});

describe("quickFillGrid (Yes = +x / No = 0)", () => {
  const grid = (labels: string[]): GridItem => ({
    id: "g",
    type: "grid",
    title: "Criteria",
    columns: labels.map((label, i) => ({ id: `c-${i}`, label })),
    rows: [0, 1].map((i) => ({ id: `r-${i}`, label: `Row ${i}`, key: "", keyNorm: "", required: true, points: { "c-0": 7, "c-1": 7 } })),
  });

  it("gives the “Yes” column x and every other column 0, on every row", () => {
    const out = quickFillGrid(grid(["No", "Yes", "Partly"]), 2);
    expect(out.rows.map((r) => r.points)).toEqual([
      { "c-0": 0, "c-1": 2, "c-2": 0 },
      { "c-0": 0, "c-1": 2, "c-2": 0 },
    ]);
  });

  it("uses the first column when none is called Yes", () => {
    expect(quickFillGrid(grid(["Done", "Not done"]), 1.5).rows[0].points).toEqual({ "c-0": 1.5, "c-1": 0 });
  });
});
