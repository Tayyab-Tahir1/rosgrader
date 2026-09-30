/**
 * Line diff for the similarity side-by-side view: rows pair a line of "theirs" with a line of "this student",
 * `same` marks matching regions (highlighted). Plain LCS; inputs are capped so it stays cheap.
 */
export interface DiffSide {
  n: number;
  text: string;
}

export interface DiffRow {
  left: DiffSide | null;
  right: DiffSide | null;
  same: boolean;
}

export const MAX_DIFF_LINES = 1500;

/** Comparison key: whitespace-insensitive (indentation changes still count as the same line). */
const key = (s: string) => s.replace(/\s+/g, " ").trim();

export function sideBySide(leftText: string, rightText: string): { rows: DiffRow[]; truncated: boolean; sameLines: number } {
  const L = leftText.split(/\r?\n/);
  const R = rightText.split(/\r?\n/);
  const truncated = L.length > MAX_DIFF_LINES || R.length > MAX_DIFF_LINES;
  const a = L.slice(0, MAX_DIFF_LINES);
  const b = R.slice(0, MAX_DIFF_LINES);
  const n = a.length;
  const m = b.length;
  const ka = a.map(key);
  const kb = b.map(key);
  // lcs[i][j] = LCS length of a[i..], b[j..]
  const w = m + 1;
  const lcs = new Int32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = ka[i] === kb[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  let sameLines = 0;
  while (i < n || j < m) {
    if (i < n && j < m && ka[i] === kb[j]) {
      const same = ka[i] !== "";
      if (same) sameLines += 1;
      rows.push({ left: { n: i + 1, text: a[i] }, right: { n: j + 1, text: b[j] }, same });
      i += 1;
      j += 1;
    } else if (j < m && (i >= n || lcs[i * w + j + 1] >= lcs[(i + 1) * w + j])) {
      rows.push({ left: null, right: { n: j + 1, text: b[j] }, same: false });
      j += 1;
    } else {
      rows.push({ left: { n: i + 1, text: a[i] }, right: null, same: false });
      i += 1;
    }
  }
  return { rows, truncated, sameLines };
}
