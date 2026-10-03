import { createHash } from "node:crypto";
import { type GridItem, type Item, mapMedia, normKey, type Option, own, type Rubric } from "./model";

/**
 * Comparing a freshly loaded Google Form with the sheet in the app ("Update from link"). Points are set in the
 * app (the public form has none), so a reload carries the app's points over to every question and option that
 * is still there; only a change of the form's structure makes a new version.
 */

export interface SheetDiff {
  added: string[];
  removed: string[];
  renamed: string[];
  /** Matched questions that changed otherwise (required, type, description, …). */
  details: number;
}

const norm = (s: string) => normKey(s).toLowerCase();
const q = (s: string) => `“${s}”`;

/** Pair `after` entries with `before` entries, trying each key in turn; returns after → before. */
function pair<T>(before: readonly T[], after: readonly T[], keys: ((x: T) => string)[]): Map<T, T> {
  const out = new Map<T, T>();
  const used = new Set<T>();
  for (const key of keys) {
    for (const a of after) {
      if (out.has(a)) continue;
      const b = before.find((x) => !used.has(x) && key(x) === key(a));
      if (b) {
        out.set(a, b);
        used.add(b);
      }
    }
  }
  return out;
}

const itemsOf = (r: Rubric): Item[] => r.sections.flatMap((s) => s.items);
const pairItems = (before: Rubric, after: Rubric) => pair(itemsOf(before), itemsOf(after), [(i) => i.id, (i) => `${i.type}|${norm(i.title)}`]);
const pairOptions = (before: readonly Option[], after: readonly Option[]) => pair(before, after, [(o) => norm(o.label), (o) => o.id]);
const pairColumns = (before: GridItem["columns"], after: GridItem["columns"]) => pair(before, after, [(c) => norm(c.label), (c) => c.id]);
const pairRows = (before: GridItem["rows"], after: GridItem["rows"]) => pair(before, after, [(r) => r.id, (r) => norm(r.label)]);

const hasOptions = (i: Item): i is Extract<Item, { options: Option[] }> => "options" in i;

function diffNamed<T>(
  diff: SheetDiff,
  kind: string,
  before: readonly T[],
  after: readonly T[],
  paired: Map<T, T>,
  label: (x: T) => string,
  where: string,
): void {
  const matched = new Set(paired.values());
  for (const a of after) {
    const b = paired.get(a);
    if (!b) diff.added.push(`${kind} ${q(label(a))}${where}`);
    else if (label(a) !== label(b)) diff.renamed.push(`${kind} ${q(label(b))} → ${q(label(a))}${where}`);
  }
  for (const b of before) if (!matched.has(b)) diff.removed.push(`${kind} ${q(label(b))}${where}`);
}

/** What changed between two sheets' structures (points are ignored). */
export function diffSheets(before: Rubric, after: Rubric): SheetDiff {
  const diff: SheetDiff = { added: [], removed: [], renamed: [], details: 0 };
  const items = pairItems(before, after);
  diffNamed(diff, "question", itemsOf(before), itemsOf(after), items, (i) => i.title, "");
  for (const [a, b] of items) {
    const where = ` in ${q(a.title)}`;
    if (hasOptions(a) && hasOptions(b)) diffNamed(diff, "option", b.options, a.options, pairOptions(b.options, a.options), (o) => o.label, where);
    if (a.type === "grid" && b.type === "grid") {
      diffNamed(diff, "row", b.rows, a.rows, pairRows(b.rows, a.rows), (r) => r.label, where);
      diffNamed(diff, "column", b.columns, a.columns, pairColumns(b.columns, a.columns), (c) => c.label, where);
    }
    const required = (i: Item) => ("required" in i ? i.required : null);
    if (a.type !== b.type || required(a) !== required(b) || (a.description ?? "") !== (b.description ?? "")) diff.details += 1;
  }
  return diff;
}

export function isEmptyDiff(d: SheetDiff): boolean {
  return d.added.length + d.removed.length + d.renamed.length + d.details === 0;
}

/** `next` (a fresh import) with the points of `from` on every question/option that is still there. */
export function carryPoints(next: Rubric, from: Rubric): Rubric {
  const items = pairItems(from, next);
  const carry = (item: Item): Item => {
    const old = items.get(item);
    if (!old) return item;
    if (hasOptions(item) && hasOptions(old)) {
      const opts = pairOptions(old.options, item.options);
      return { ...item, options: item.options.map((o) => ({ ...o, points: opts.get(o)?.points ?? o.points })) };
    }
    if (item.type === "grid" && old.type === "grid") {
      const cols = pairColumns(old.columns, item.columns);
      const rows = pairRows(old.rows, item.rows);
      return {
        ...item,
        rows: item.rows.map((r) => {
          const was = rows.get(r);
          if (!was) return r;
          // A column missing from `points` is worth 0, so only columns with a value are written.
          const points = item.columns.flatMap((c) => {
            const old = cols.get(c);
            const value = old ? own(was.points, old.id) : own(r.points, c.id);
            return value === undefined ? [] : [[c.id, value] as const];
          });
          return { ...r, points: Object.fromEntries(points) };
        }),
      };
    }
    return item;
  };
  return { ...next, sections: next.sections.map((s) => ({ ...s, items: s.items.map(carry) })) };
}

/** A grid column missing from a row's `points` is worth 0: `{c: 0}` and `{}` are the same sheet. */
function withoutZeroGridPoints(r: Rubric): Rubric {
  const clean = (item: Item): Item =>
    item.type === "grid" ? { ...item, rows: item.rows.map((row) => ({ ...row, points: Object.fromEntries(Object.entries(row.points).filter(([, v]) => v !== 0)) })) } : item;
  return { ...r, sections: r.sections.map((s) => ({ ...s, items: s.items.map(clean) })) };
}

/** Content identity for "Nothing changed": ignores row ids, version, status, task and stored picture ids. */
export function sheetFingerprint(r: Rubric): string {
  const plain = withoutZeroGridPoints(mapMedia(r, (m) => ({ ...m, mediaId: null, alt: "" })));
  const content = { ...plain, id: undefined, version: undefined, status: undefined, taskId: undefined };
  return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

export function isUnchanged(current: Rubric, next: Rubric): boolean {
  return sheetFingerprint(current) === sheetFingerprint(next);
}
