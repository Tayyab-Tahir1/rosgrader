import { useMemo } from "react";
import { highlightPython, type Token, type TokenKind } from "@/lib/highlight";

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

/** Height of one code row in px (`leading-5`): lets scroll positions be computed from line numbers. */
export const LINE_HEIGHT = 20;
