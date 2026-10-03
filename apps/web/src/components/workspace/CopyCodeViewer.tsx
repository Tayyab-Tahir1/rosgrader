"use client";

import { Copy } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { codeMetrics, currentLinePx, readingAnchor, scrollTopForLine, TOKEN_CLASS, useCodeZoom, useHighlightedLines } from "@/components/similarity/code-lines";
import { percent } from "@/components/similarity/peer-colors";
import { type CopyPeer, strongestPeers } from "@/components/similarity/types";
import { CodeZoomControl, onCodeZoomKey } from "@/components/theme/CodeZoomControl";
import { Button } from "@/components/ui/button";
import { adjacentSection, type CopySection } from "@/lib/checker-client/regions";
import { cn } from "@/lib/utils";

const PAD_TOP = 8; // px, set inline on the code box (not rem-based py-2, which grows with the text size)
const HOVER_OPEN_MS = 120;
const HOVER_CLOSE_MS = 220;

interface Active {
  section: number;
  /** The line the popover hangs from: the hovered line, or the first line of the section. */
  line: number;
}

const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/**
 * The code viewer for a file that matches other students: copied sections are tinted with a gutter marker, and
 * hover, focus or click opens a popover naming the matching students. `]` and `[` jump between sections.
 */
export function CopyCodeViewer({
  path,
  source,
  highlightLine,
  scrollTo,
  sections,
  peers,
  onCompare,
}: {
  path: string;
  source: string;
  highlightLine?: number;
  /** Scroll to this line (a new `seq` scrolls again) without marking it as evidence. */
  scrollTo?: { line: number; seq: number } | null;
  sections: CopySection[];
  peers: Map<number, CopyPeer>;
  onCompare: (request: { peers: number[]; line: number | null }) => void;
}) {
  const lines = useHighlightedLines(path, source);
  const scroller = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<Active | null>(null);
  const [focusContent, setFocusContent] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cursor = useRef<number | null>(null);
  const content = useRef<HTMLDivElement>(null);

  const owner = useMemo(() => {
    const map: number[] = new Array(lines.length + 2).fill(-1);
    sections.forEach((s, i) => {
      for (let n = s.start; n <= Math.min(s.end, lines.length); n += 1) map[n] = i;
    });
    return map;
  }, [sections, lines.length]);

  const schedule = useCallback((next: Active | null, ms: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setFocusContent(false);
      setActive(next);
    }, ms);
  }, []);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const zoom = useCodeZoom();
  const scrollToLine = useCallback((line: number) => {
    const box = scroller.current;
    if (box) box.scrollTop = scrollTopForLine(line, currentLinePx(), PAD_TOP, box.clientHeight);
  }, []);
  useEffect(() => {
    if (highlightLine) scrollToLine(highlightLine);
    else if (scroller.current && !scrollTo) scroller.current.scrollTop = 0;
    // a requested jump is applied by the next effect
  }, [highlightLine, path, scrollToLine, scrollTo]);
  // a zoom change keeps the line being read in place: the last jump target, else the evidence line, else the top line
  const lastZoom = useRef(zoom);
  useLayoutEffect(() => {
    const before = lastZoom.current;
    lastZoom.current = zoom;
    const box = scroller.current;
    if (before === zoom || !box) return;
    // measured with the row height the pane had before the change
    const anchor = readingAnchor(box.scrollTop, box.clientHeight, codeMetrics(before).linePx, PAD_TOP, cursor.current ?? highlightLine ?? null);
    if (anchor.centred) scrollToLine(anchor.line);
    else box.scrollTop = scrollTopForLine(anchor.line, codeMetrics(zoom).linePx, PAD_TOP);
  }, [zoom, highlightLine, scrollToLine]);
  useEffect(() => {
    if (scrollTo) {
      cursor.current = scrollTo.line;
      scrollToLine(scrollTo.line);
    }
  }, [scrollTo, scrollToLine]);

  const jump = useCallback(
    (dir: 1 | -1) => {
      const box = scroller.current;
      if (!box || sections.length === 0) return;
      // after a jump the section sits mid-pane: keep stepping from it; once the reader has scrolled away, step from the top of the view
      const from = readingAnchor(box.scrollTop, box.clientHeight, currentLinePx(), PAD_TOP, cursor.current).line;
      const next = adjacentSection(sections, from, dir);
      if (!next) return;
      cursor.current = next.start;
      scrollToLine(next.start);
      box.querySelector<HTMLButtonElement>(`[data-marker="${sections.indexOf(next)}"]`)?.focus({ preventScroll: true });
    },
    [sections, scrollToLine],
  );
  useEffect(() => {
    if (sections.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "]" && e.key !== "[") || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      // the compare view owns the keys while it is open; another dialog does too, unless this viewer sits inside it (the evidence drawer)
      if (document.querySelector('[data-testid="compare-dialog"]')) return;
      const dialog = document.querySelector('[data-slot="dialog-content"]');
      if (dialog && !dialog.contains(scroller.current)) return;
      e.preventDefault();
      jump(e.key === "]" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sections.length, jump]);

  const section = active ? (sections[active.section] ?? null) : null;
  // Enter or a click on a marker moves the keyboard into the popover (its buttons live in a portal)
  useEffect(() => {
    if (focusContent && section) content.current?.querySelector<HTMLElement>("button")?.focus();
  }, [focusContent, section]);
  const filePeers = [...peers.values()];
  return (
    <PopoverPrimitive.Root
      open={section !== null}
      onOpenChange={(o) => {
        if (!o) {
          setFocusContent(false);
          setActive(null);
        }
      }}
    >
      <div className="relative h-full">
        <CodeZoomControl className="absolute right-4 bottom-3 z-10 opacity-70 transition-opacity hover:opacity-100 focus-within:opacity-100" />
        <div ref={scroller} onKeyDown={onCodeZoomKey} tabIndex={0} className="code-text relative h-full overflow-auto bg-surface font-mono" aria-label={`Source of ${path}`}>
          <div className="relative min-w-max" style={{ paddingTop: PAD_TOP, paddingBottom: PAD_TOP }}>
            {active && (
              <PopoverPrimitive.Anchor asChild>
                <div aria-hidden className="pointer-events-none absolute left-0 w-6" style={{ top: `calc(${PAD_TOP}px + ${active.line - 1} * var(--code-line))`, height: "var(--code-line)" }} />
              </PopoverPrimitive.Anchor>
            )}
            {lines.map((tokens, i) => {
              const n = i + 1;
              const index = owner[n];
              const copied = index >= 0 ? sections[index] : null;
              const strong = copied ? copied.peers.some((p) => peers.get(p.studentId)?.level === "strong") : false;
              const evidence = n === highlightLine;
              return (
                <div
                  key={n}
                  data-line={n}
                  data-copied={copied ? index : undefined}
                  onPointerEnter={copied ? (e) => e.pointerType === "mouse" && schedule({ section: index, line: n }, HOVER_OPEN_MS) : undefined}
                  onPointerLeave={copied ? (e) => e.pointerType === "mouse" && schedule(null, HOVER_CLOSE_MS) : undefined}
                  className={cn(
                    "flex h-[var(--code-line)]",
                    copied && (strong ? "bg-fail-bg shadow-[inset_3px_0_0_var(--status-fail)]" : "bg-warn-bg shadow-[inset_3px_0_0_var(--status-warn)]"),
                    evidence && "outline outline-1 -outline-offset-1 outline-fail",
                  )}
                >
                  <span className="flex w-6 shrink-0 items-center justify-center">
                    {copied && n === copied.start && (
                      <button
                        type="button"
                        data-marker={index}
                        data-testid="copy-marker"
                        aria-label={`Copied lines ${copied.start} to ${copied.end}: matches ${new Set(copied.peers.map((p) => p.studentId)).size} student${new Set(copied.peers.map((p) => p.studentId)).size === 1 ? "" : "s"}`}
                        onFocus={() => schedule({ section: index, line: n }, 0)}
                        onBlur={(e) => {
                          // moving into the popover (or clicking in it) is not leaving
                          if (content.current?.contains(e.relatedTarget as Node | null)) return;
                          schedule(null, HOVER_CLOSE_MS);
                        }}
                        onClick={() => {
                          if (timer.current) clearTimeout(timer.current);
                          setFocusContent(true);
                          setActive({ section: index, line: n });
                        }}
                        className={cn("grid size-4 place-items-center rounded-[var(--p-radius-1)] outline-none focus-visible:outline-2 focus-visible:outline-focus", strong ? "text-fail" : "text-warn")}
                      >
                        <Copy className="size-3" aria-hidden strokeWidth={2.5} />
                      </button>
                    )}
                  </span>
                  <span className={cn("w-10 shrink-0 pr-4 text-right text-ink-3 select-none", evidence && "font-medium text-fail")}>{n}</span>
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
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={12}
          data-testid="section-popover"
          ref={content}
          onOpenAutoFocus={(e) => {
            if (!focusContent) e.preventDefault();
          }}
          onPointerEnter={() => timer.current && clearTimeout(timer.current)}
          onPointerLeave={(e) => e.pointerType === "mouse" && schedule(null, HOVER_CLOSE_MS)}
          className="z-50 w-80 rounded-[var(--panel-radius)] border border-rule-strong bg-raised p-3 text-ink shadow-[0_12px_32px_rgb(0_0_0/0.18)] data-[state=open]:animate-in data-[state=open]:fade-in-0 motion-reduce:animate-none"
        >
          {section && (
            <>
              <p className="flex items-center gap-1.5 text-[0.8125rem] font-semibold">
                <Copy className="size-4 text-warn" aria-hidden /> Lines {section.start}–{section.end} also appear in
              </p>
              <ul className="mt-2 grid gap-1.5">
                {section.peers.map((p, i) => {
                  const info = peers.get(p.studentId);
                  return (
                    <li key={`${p.studentId}-${i}`} data-testid="section-peer" className="rounded-[var(--p-radius-1)] border border-rule px-2 py-1.5 text-[0.8125rem]">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="font-medium">
                          {info?.name ?? `Student #${p.studentId}`} <span className="font-mono text-xs font-normal text-ink-3">{info?.code}</span>
                        </span>
                        <span className="font-mono text-xs text-ink-2">{info ? percent(info.score) : ""}</span>
                      </span>
                      <span className="block font-mono text-xs break-all text-ink-2">
                        {p.peerFile}:{p.peerLines[0]}–{p.peerLines[1]}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <Button
                  size="xs"
                  data-testid="compare-section"
                  onClick={() => {
                    const ids = [...new Set(section.peers.map((p) => p.studentId))].map((studentId) => ({ studentId, score: peers.get(studentId)?.score ?? 0 }));
                    onCompare({ peers: strongestPeers(ids).map((p) => p.studentId), line: section.start });
                    setActive(null);
                  }}
                >
                  Compare this section
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  data-testid="compare-all-from-section"
                  onClick={() => {
                    onCompare({ peers: strongestPeers(filePeers).map((p) => p.studentId), line: null });
                    setActive(null);
                  }}
                >
                  Compare all
                </Button>
              </div>
              <p className="mt-2 text-[0.6875rem] text-ink-3">Possible copying — review. Press ] or [ to move between copied sections.</p>
            </>
          )}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
