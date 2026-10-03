import { useMemo, useSyncExternalStore } from "react";
import { codeMetrics, normalizeCodeZoom } from "@/lib/db/appearance-values";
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
