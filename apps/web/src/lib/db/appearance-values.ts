/** Appearance presets and validation — pure, so client code (pre-paint script, code viewers) can share them. */

/** App text size presets: the root font size is 15 / 16 / 18 px (globals.css). */
export const TEXT_SIZES = ["s", "m", "l"] as const;
export type TextSize = (typeof TEXT_SIZES)[number];
/** Code-viewer zoom steps in percent; separate from the text size. */
export const CODE_ZOOMS = [90, 100, 110, 125, 140, 150, 160] as const;
export const MIN_ZOOM = 90;
export const MAX_ZOOM = 160;

export interface Appearance {
  textSize: TextSize;
  codeZoom: number;
}

export const DEFAULT_APPEARANCE: Appearance = { textSize: "m", codeZoom: 100 };

export const isTextSize = (v: unknown): v is TextSize => typeof v === "string" && (TEXT_SIZES as readonly string[]).includes(v);
export const isZoom = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= MIN_ZOOM && v <= MAX_ZOOM;

/** Untrusted → a preset (default "m"). */
export function normalizeTextSize(v: unknown): TextSize {
  return isTextSize(v) ? v : DEFAULT_APPEARANCE.textSize;
}

/** Untrusted → a whole percent in 90–160 (default 100). Accepts a plain decimal string ("125"). */
export function normalizeCodeZoom(v: unknown): number {
  const n = typeof v === "string" && /^\d{1,3}$/.test(v) ? Number(v) : v;
  return isZoom(n) ? n : DEFAULT_APPEARANCE.codeZoom;
}

/** The next zoom preset up or down (stays at the ends). */
export function stepZoom(current: number, dir: 1 | -1): number {
  const z = normalizeCodeZoom(current);
  const next = dir === 1 ? CODE_ZOOMS.find((s) => s > z) : [...CODE_ZOOMS].reverse().find((s) => s < z);
  return next ?? z;
}

/** Code text at 100 % zoom: the former `text-[0.78rem] leading-5` at a 16 px root, now fixed in px so the app text size doesn't leak in. */
export const BASE_FONT_PX = 12.48;
export const BASE_LINE_PX = 20;

export interface CodeMetrics {
  fontPx: number;
  /** Height of one code row: a whole number of px, so scroll positions can be computed exactly from line numbers. */
  linePx: number;
}

/** Font size and row height at a zoom percent (90–160; anything else counts as 100). */
export function codeMetrics(zoom: number): CodeMetrics {
  const z = Number.isInteger(zoom) && zoom >= MIN_ZOOM && zoom <= MAX_ZOOM ? zoom : 100;
  return { fontPx: Math.round(BASE_FONT_PX * z) / 100, linePx: Math.round((BASE_LINE_PX * z) / 100) };
}

/** scrollTop that puts `line` at the top (or, given the viewport height, in the middle) of a box padded by `pad`. */
export function scrollTopForLine(line: number, linePx: number, pad: number, viewport = 0): number {
  return Math.max(0, pad + (line - 1) * linePx - viewport / 2);
}

/** The line at a scroll offset. */
export function lineAt(scrollTop: number, linePx: number, pad: number): number {
  return Math.floor((scrollTop - pad) / linePx) + 1;
}
