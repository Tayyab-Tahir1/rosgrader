import { useMemo, useSyncExternalStore } from "react";
import { codeMetrics, lineAt, normalizeCodeZoom } from "@/lib/db/appearance-values";
import { highlightPython, type Token, type TokenKind } from "@/lib/highlight";

export { BASE_FONT_PX, BASE_LINE_PX, type CodeMetrics, codeMetrics, lineAt, scrollTopForLine } from "@/lib/db/appearance-values";

export const TOKEN_CLASS: Record<TokenKind, string> = {
  plain: "",
  keyword: "text-[var(--code-keyword)]",
  string: "text-[var(--code-string)]",
  comment: "text-[var(--code-comment)] italic",
  number: "text-[var(--code-number)]",
  fn: "text-[var(--code-fn)]",
};

/** Syntax-highlighted lines (Python only; other files stay plain). */
export function useHighlightedLines(path: string, source: string): Token[][] {
  return useMemo(() => (path.endsWith(".py") ? highlightPython(source) : source.split("\n").map((text) => [{ kind: "plain" as const, text }])), [path, source]);
}

/**
 * The line a reader is looking at: a jump target that still sits mid-pane (within half a pane of the centre), else the
 * line at the top of the view — e.g. what `]` steps on from, or what a zoom change keeps in place.
 */
export function readingAnchor(scrollTop: number, viewport: number, linePx: number, pad: number, target: number | null): { line: number; centred: boolean } {
  const centre = Math.round((scrollTop + viewport / 2 - pad) / linePx) + 1;
  if (target !== null && Math.abs(target - centre) <= Math.ceil(viewport / linePx / 2) + 1) return { line: target, centred: true };
  return { line: lineAt(scrollTop, linePx, pad), centred: false };
}

const zoomOf = () => normalizeCodeZoom(document.documentElement.dataset.codeZoom);
function subscribeZoom(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-code-zoom"] });
  return () => observer.disconnect();
}

/** The current code zoom (set on <html> by the pre-paint script and the zoom controls). */
export function useCodeZoom(): number {
  return useSyncExternalStore(subscribeZoom, zoomOf, () => 100);
}

/** Row height in px right now — read at call time so scroll maths is right even before React re-renders. */
export const currentLinePx = (): number => codeMetrics(zoomOf()).linePx;
