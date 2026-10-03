"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { highlightPython, type TokenKind } from "@/lib/highlight";
import { codeMetrics, lineAt, scrollTopForLine, useCodeZoom } from "@/components/similarity/code-lines";
import { CodeZoomControl, onCodeZoomKey } from "@/components/theme/CodeZoomControl";
import { cn } from "@/lib/utils";

const PAD_TOP = 8; // px, set inline on the code box (not rem-based py-2, which grows with the text size)

const TOKEN_CLASS: Record<TokenKind, string> = {
  plain: "",
  keyword: "text-[var(--code-keyword)]",
  string: "text-[var(--code-string)]",
  comment: "text-[var(--code-comment)] italic",
  number: "text-[var(--code-number)]",
  fn: "text-[var(--code-fn)]",
};

export function CodeViewer({ path, source, highlightLine }: { path: string; source: string; highlightLine?: number }) {
  const isPython = path.endsWith(".py");
  const lines = useMemo(() => (isPython ? highlightPython(source) : source.split("\n").map((text) => [{ kind: "plain" as const, text }])), [isPython, source]);
  const target = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = scroller.current;
    const row = target.current;
    if (!box) return;
    box.scrollTop = row ? Math.max(0, row.offsetTop - box.clientHeight / 2) : 0;
  }, [highlightLine, path]);
  // a zoom change keeps the evidence line centred, or else the line at the top of the view
  const zoom = useCodeZoom();
  const lastZoom = useRef(zoom);
  useLayoutEffect(() => {
    const before = lastZoom.current;
    lastZoom.current = zoom;
    const box = scroller.current;
    if (before === zoom || !box) return;
    const row = target.current;
    if (row) box.scrollTop = Math.max(0, row.offsetTop - box.clientHeight / 2);
    else box.scrollTop = scrollTopForLine(lineAt(box.scrollTop, codeMetrics(before).linePx, PAD_TOP), codeMetrics(zoom).linePx, PAD_TOP);
  }, [zoom]);
  return (
    <div className="relative h-full">
      <CodeZoomControl className="absolute right-4 bottom-3 z-10 opacity-70 transition-opacity hover:opacity-100 focus-within:opacity-100" />
      <div ref={scroller} onKeyDown={onCodeZoomKey} tabIndex={0} className="code-text relative h-full overflow-auto bg-surface font-mono" aria-label={`Source of ${path}`}>
        <div className="min-w-max" style={{ paddingTop: PAD_TOP, paddingBottom: PAD_TOP }}>
          {lines.map((tokens, i) => {
            const n = i + 1;
            const hit = n === highlightLine;
            return (
              <div key={n} ref={hit ? target : undefined} className={cn("flex h-[var(--code-line)]", hit && "bg-fail-bg shadow-[inset_2px_0_0_var(--status-fail)]")} data-line={n}>
                <span className={cn("w-12 shrink-0 pr-4 text-right text-ink-3 select-none", hit && "font-medium text-fail")}>{n}</span>
                <code className="pr-6 whitespace-pre">
                  {tokens.map((t, j) => (
                    <span key={j} className={TOKEN_CLASS[t.kind]}>
                      {t.text}
                    </span>
                  ))}
                </code>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
