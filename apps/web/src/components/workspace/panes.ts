/** S36: the review workspace's pane widths, chosen by dragging the dividers; kept in a cookie so the page renders at them. */
export const PANES_COOKIE = "rg_panes";

export interface PaneSizes {
  /** File list width in px; null = the layout's default. */
  files: number | null;
  /** Report + grading sheet width in px; null = the layout's default. */
  sheet: number | null;
}

export const PANE_LIMITS = {
  files: { min: 160, max: 480 },
  sheet: { min: 300, max: 900 },
} as const;
/** The code / screenshots column never gets narrower than this while dragging. */
export const MIN_MAIN = 360;

export const DEFAULT_PANES: PaneSizes = { files: null, sheet: null };

const clampTo = (n: number, { min, max }: { min: number; max: number }) => Math.round(Math.min(max, Math.max(min, n)));

function one(raw: string | undefined, limits: { min: number; max: number }): number | null {
  if (!raw || !/^\d{2,4}$/.test(raw)) return null;
  return clampTo(Number(raw), limits);
}

/** "220.420" → sizes; anything malformed falls back to the defaults, part by part. */
export function parsePanes(value: string | undefined): PaneSizes {
  const [files, sheet] = (value ?? "").split(".");
  return { files: one(files, PANE_LIMITS.files), sheet: one(sheet, PANE_LIMITS.sheet) };
}

export function formatPanes(p: PaneSizes): string {
  return `${p.files ?? ""}.${p.sheet ?? ""}`;
}

export function clampPane(which: keyof PaneSizes, px: number): number {
  return clampTo(px, PANE_LIMITS[which]);
}
