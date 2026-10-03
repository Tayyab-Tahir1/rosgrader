import type { GridItem, Item, ItemType, Media, Rubric, Section } from "./model";

/** Pure, immutable edit operations for the rubric builder (the UI only wires them to controls). */

export function newId(prefix: string): string {
  const raw = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `${prefix}-${raw.replace(/-/g, "").slice(0, 10)}`;
}

export function move<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= list.length) return [...list];
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(to, out.length)), 0, x);
  return out;
}

export const ITEM_LABELS: Record<ItemType, string> = {
  grid: "Grid (rows × options)",
  single_choice: "Single choice",
  multi_choice: "Multiple choice",
  dropdown: "Dropdown",
  short_text: "Short text",
  long_text: "Long text / comment",
  text_block: "Text block",
  media_block: "Image or video",
};

export function newItem(type: ItemType): Item {
  const id = newId("i");
  const keyed = { key: "", keyNorm: "", required: true };
  switch (type) {
    case "grid": {
      const cols = [
        { id: newId("c"), label: "Yes" },
        { id: newId("c"), label: "No" },
      ];
      return {
        id,
        type,
        title: "New criterion",
        columns: cols,
        rows: [{ id: newId("r"), label: "New row", ...keyed, points: { [cols[0].id]: 1, [cols[1].id]: 0 } }],
      };
    }
    case "single_choice":
    case "multi_choice":
    case "dropdown":
      return {
        id,
        type,
        title: "New question",
        ...keyed,
        required: type !== "multi_choice",
        options: [
          { id: newId("o"), label: "Option 1", points: 0 },
          { id: newId("o"), label: "Option 2", points: 0 },
        ],
      };
    case "short_text":
    case "long_text":
      return { id, type, title: type === "long_text" ? "Comments to the student" : "New question", ...keyed, required: false };
    case "text_block":
      return { id, type, title: "Instructions", description: "" };
    case "media_block":
      return { id, type, title: "Reference", media: [] };
  }
}

export function newSection(n: number): Section {
  return { id: newId("s"), title: `Section ${n}`, items: [] };
}

function mapSection(r: Rubric, sectionId: string, fn: (s: Section) => Section): Rubric {
  return { ...r, sections: r.sections.map((s) => (s.id === sectionId ? fn(s) : s)) };
}

export function updateSection(r: Rubric, sectionId: string, patch: Partial<Omit<Section, "id" | "items">>): Rubric {
  return mapSection(r, sectionId, (s) => ({ ...s, ...patch }));
}

export function addSection(r: Rubric, at: number = r.sections.length): Rubric {
  const sections = [...r.sections];
  sections.splice(at, 0, newSection(r.sections.length + 1));
  return { ...r, sections };
}

export function removeSection(r: Rubric, sectionId: string): Rubric {
  return { ...r, sections: r.sections.filter((s) => s.id !== sectionId) };
}

export function moveSection(r: Rubric, from: number, to: number): Rubric {
  return { ...r, sections: move(r.sections, from, to) };
}

export function addItem(r: Rubric, sectionId: string, type: ItemType, at?: number): { rubric: Rubric; itemId: string } {
  const item = newItem(type);
  const rubric = mapSection(r, sectionId, (s) => {
    const items = [...s.items];
    items.splice(at ?? items.length, 0, item);
    return { ...s, items };
  });
  return { rubric, itemId: item.id };
}

export function updateItem(r: Rubric, sectionId: string, itemId: string, fn: (item: Item) => Item): Rubric {
  return mapSection(r, sectionId, (s) => ({ ...s, items: s.items.map((i) => (i.id === itemId ? fn(i) : i)) }));
}

export function removeItem(r: Rubric, sectionId: string, itemId: string): Rubric {
  return mapSection(r, sectionId, (s) => ({ ...s, items: s.items.filter((i) => i.id !== itemId) }));
}

export function duplicateItem(r: Rubric, sectionId: string, itemId: string): Rubric {
  return mapSection(r, sectionId, (s) => {
    const i = s.items.findIndex((x) => x.id === itemId);
    if (i < 0) return s;
    const copy = reId(structuredClone(s.items[i]));
    copy.title = `${copy.title} (copy)`;
    const items = [...s.items];
    items.splice(i + 1, 0, copy);
    return { ...s, items };
  });
}

/** Move an item within or across sections (drag and drop, or the keyboard move buttons). */
export function moveItem(r: Rubric, from: { sectionId: string; itemId: string }, to: { sectionId: string; index: number }): Rubric {
  const src = r.sections.find((s) => s.id === from.sectionId);
  const item = src?.items.find((i) => i.id === from.itemId);
  if (!src || !item) return r;
  if (from.sectionId === to.sectionId) {
    return mapSection(r, src.id, (s) => ({ ...s, items: move(s.items, s.items.indexOf(item), to.index) }));
  }
  const without = removeItem(r, from.sectionId, from.itemId);
  return mapSection(without, to.sectionId, (s) => {
    const items = [...s.items];
    items.splice(Math.max(0, Math.min(to.index, items.length)), 0, item);
    return { ...s, items };
  });
}

/** Fresh ids for a copied item (and its rows, columns, options, media), keeping per-column points. */
function reId(item: Item): Item {
  const media = item.media?.map((m) => ({ ...m, id: newId("m") }));
  const base = { ...item, id: newId("i"), ...(media ? { media } : {}) };
  if (base.type === "grid") {
    const colMap = new Map(base.columns.map((c) => [c.id, newId("c")]));
    return {
      ...base,
      columns: base.columns.map((c) => ({ ...c, id: colMap.get(c.id)! })),
      rows: base.rows.map((row) => ({
        ...row,
        id: newId("r"),
        points: Object.fromEntries(Object.entries(row.points).map(([k, v]) => [colMap.get(k) ?? k, v])),
      })),
    };
  }
  if (base.type === "single_choice" || base.type === "multi_choice" || base.type === "dropdown") {
    return { ...base, options: base.options.map((o) => ({ ...o, id: newId("o") })) };
  }
  return base;
}

/* ── Grid helpers ── */

export function addColumn(item: GridItem, label = `Option ${item.columns.length + 1}`): GridItem {
  return { ...item, columns: [...item.columns, { id: newId("c"), label }] };
}

export function removeColumn(item: GridItem, columnId: string): GridItem {
  return {
    ...item,
    columns: item.columns.filter((c) => c.id !== columnId),
    rows: item.rows.map((row) => ({ ...row, points: Object.fromEntries(Object.entries(row.points).filter(([k]) => k !== columnId)) })),
  };
}

export function addRow(item: GridItem, label = "New row"): GridItem {
  const points = Object.fromEntries(item.columns.map((c, i) => [c.id, i === 0 ? 1 : 0]));
  return { ...item, rows: [...item.rows, { id: newId("r"), label, key: "", keyNorm: "", required: true, points }] };
}

/* ── Media ── */

export function newMedia(upload: { id: string; kind: "image" | "video" }): Media {
  return { id: newId("m"), kind: upload.kind, mediaId: upload.id, alt: "" };
}

/** "Yes = +x / No = 0": on every row, the column labelled Yes (else the first one) is worth x, the others 0. */
export function quickFillGrid(item: GridItem, x: number): GridItem {
  const yes = item.columns.find((c) => /^\s*yes\s*$/i.test(c.label)) ?? item.columns[0];
  if (!yes) return item;
  return { ...item, rows: item.rows.map((r) => ({ ...r, points: Object.fromEntries(item.columns.map((c) => [c.id, c.id === yes.id ? x : 0])) })) };
}
