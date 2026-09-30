/** Leading `Task <n>[.<m>]` of a Moodle assignment title (`,` and `_` accepted as the decimal separator). */
const LEADING_NUMBER = /^\s*task[\s_-]*(\d+(?:[.,_]\d+)?)/i;

export interface TaskSlug {
  slug: string;
  /** False when the title carries no task number and the slug is a slugified fallback (caller should flag it). */
  numbered: boolean;
}

export function slugify(title: string): string {
  const s = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return s === "" ? "task" : s;
}

/**
 * `Task 3.1 - MuJoCo XML …` → `task-3.1`; the title stays the display name. Titles without a leading task
 * number fall back to `slugify(title)` with `numbered: false`.
 */
export function taskSlugFromTitle(title: string): TaskSlug {
  const m = LEADING_NUMBER.exec(title);
  if (m) return { slug: `task-${m[1].replace(/[,_]/g, ".")}`, numbered: true };
  return { slug: slugify(title), numbered: false };
}

/**
 * Slug of a bare label: an Excel sheet name (`Task1`, `Task 3.1`) or a spec id (`task-3.1`). Unlike titles the
 * whole label must be the task number, so `Task1 old` or `Notes` are not task sheets.
 */
export function slugOfTaskLabel(label: string): string | null {
  const m = /^\s*task[\s_-]*(\d+(?:[.,_]\d+)?)\s*$/i.exec(label);
  return m ? `task-${m[1].replace(/[,_]/g, ".")}` : null;
}

/** Numeric sort key of a `task-3.1` slug; unnumbered slugs sort after all numbered ones. */
export function taskSortKey(slug: string): [number, number] {
  const m = /^task-(\d+)(?:\.(\d+))?$/.exec(slug);
  return m ? [Number(m[1]), Number(m[2] ?? 0)] : [Number.MAX_SAFE_INTEGER, 0];
}
