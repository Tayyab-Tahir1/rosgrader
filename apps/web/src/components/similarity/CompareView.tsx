"use client";

import { ChevronDown, ChevronUp, Copy } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { NativeSelect } from "@/components/ui/native-select";
import type { WsSimilarity } from "@/components/workspace/types";
import { adjacentSection, anchorsOf, type Anchors, type CopySection, invertAnchors, mapLine, type MatchedRegion, sectionsForFile } from "@/lib/checker-client/regions";
import type { PeerCopies } from "@/lib/grades/similarity";
import { cn } from "@/lib/utils";
import { CodeZoomControl, onCodeZoomKey } from "@/components/theme/CodeZoomControl";
import { codeMetrics, currentLinePx, scrollTopForLine, TOKEN_CLASS, useCodeZoom, useHighlightedLines } from "./code-lines";
import { type PeerColor, peerColor, percent } from "./peer-colors";
import { MAX_COLUMNS_PEERS } from "./types";

const PAD_TOP = 8;

export interface CompareInitial {
  peers: number[];
  file: string;
  line?: number | null;
}

type Loaded = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; data: PeerCopies };

interface ColumnMarks {
  /** Line → indexes (into the shown peers) of the peers whose copied range covers it. */
  byLine: Map<number, number[]>;
}

function marksFor(ranges: { lines: [number, number]; peer: number }[]): ColumnMarks {
  const byLine = new Map<number, number[]>();
  for (const { lines, peer } of ranges) {
    for (let n = lines[0]; n <= lines[1]; n += 1) byLine.set(n, [...(byLine.get(n) ?? []), peer]);
  }
  return { byLine };
}

function Column({
  title,
  path,
  text,
  marks,
  swatch,
  scrollRef,
  onScroll,
  studentId,
  fileSwitch,
}: {
  title: string;
  path: string;
  text: string;
  marks: ColumnMarks;
  swatch?: PeerColor;
  scrollRef: (el: HTMLDivElement | null) => void;
  onScroll: () => void;
  studentId: number | "mine";
  /** Replaces the path in the header: a switcher between the peer's files that match. */
  fileSwitch?: ReactNode;
}) {
  const lines = useHighlightedLines(path, text);
  return (
    <section className="flex min-h-0 min-w-0 flex-col border-r border-rule last:border-r-0" aria-label={title} data-testid="compare-column" data-student={studentId}>
      <header className="flex items-center gap-2 border-b border-rule bg-sunken px-3 py-1.5">
        {swatch && <span aria-hidden className={cn("size-2.5 shrink-0 rounded-full", swatch.bar)} />}
        <span className="truncate text-[0.8125rem] font-medium">{title}</span>
        {fileSwitch ?? (
          <span className="ml-auto truncate font-mono text-xs text-ink-3" title={path}>
            {path}
          </span>
        )}
      </header>
      <div ref={scrollRef} onScroll={onScroll} onKeyDown={onCodeZoomKey} className="code-text min-h-0 flex-1 overflow-auto bg-surface font-mono [overflow-anchor:none]" tabIndex={0} aria-label={`Source of ${path}`}>
        <div className="min-w-max" style={{ paddingTop: PAD_TOP, paddingBottom: PAD_TOP }}>
          {lines.map((tokens, i) => {
            const n = i + 1;
            const who = marks.byLine.get(n);
            return (
              <div
                key={n}
                data-line={n}
                data-match={who ? who.join(",") : undefined}
                className={cn("flex h-[var(--code-line)]", who && (who.length === 1 ? peerColor(who[0]).tint : "bg-sunken"))}
              >
                <span aria-hidden className="flex w-3 shrink-0 gap-px">
                  {who?.map((peer) => <span key={peer} className={cn("w-[3px]", peerColor(peer).bar)} />)}
                </span>
                <span className="w-10 shrink-0 pr-3 text-right text-ink-3 select-none">{n}</span>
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
    </section>
  );
}

// row height is read at call time: it follows the code zoom (code-lines.ts)
const topLine = (el: HTMLElement) => (el.scrollTop - PAD_TOP) / currentLinePx() + 1;
const scrollTopFor = (line: number) => scrollTopForLine(line, currentLinePx(), PAD_TOP);

/**
 * This student's copy of a file next to up to three flagged peers' copies (2–4 columns). Matching lines are tinted per
 * peer (legend above); scrolling any column moves the others so that matched sections line up; ] and [ jump between
 * copied sections. Used inside a dialog and as a full page (`/review/<task>/<student>/compare`).
 */
export function CompareView({ base, candidates, initial }: { base: string; candidates: WsSimilarity[]; initial: CompareInitial }) {
  const known = useMemo(() => new Set(candidates.map((c) => c.studentId)), [candidates]);
  const [peerIds, setPeerIds] = useState(() => initial.peers.filter((id) => known.has(id)).slice(0, MAX_COLUMNS_PEERS));
  const [file, setFile] = useState(initial.file);
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [section, setSection] = useState<number | null>(null);
  // Which peer file to open: the one covering `line` of this student's file (until another file is chosen), or the viewer's pick
  const [hintLine, setHintLine] = useState<number | null>(initial.line ?? null);
  const [peerFiles, setPeerFiles] = useState<Record<number, string>>({});
  const wantedLine = useRef<number | null>(initial.line ?? null);

  const key = peerIds.join(",");
  const picks = Object.entries(peerFiles).map(([id, path]) => `${id}:${path}`).join("\n");
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const query = [`peers=${key}`, `file=${encodeURIComponent(file)}`, ...(hintLine !== null ? [`line=${hintLine}`] : []), ...(picks ? picks.split("\n").map((p) => `pf=${encodeURIComponent(p)}`) : [])];
    fetch(`${base}/peer?${query.join("&")}`, { signal: controller.signal })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as PeerCopies & { error?: string };
        if (controller.signal.aborted) return;
        setLoaded(res.ok ? { state: "ready", data: body } : { state: "error", message: body.error ?? "Could not open the files" });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ state: "error", message: "Could not open the files" });
      });
    return () => controller.abort();
  }, [base, file, key, hintLine, picks]);

  const toggle = (id: number) => {
    const next = peerIds.includes(id) ? peerIds.filter((x) => x !== id) : [...peerIds, id];
    if (next.length === 0 || next.length > MAX_COLUMNS_PEERS) return; // at least one, at most three columns of peers
    setLoaded({ state: "loading" });
    setSection(null);
    setPeerIds(next);
  };

  const data = loaded.state === "ready" ? loaded.data : null;
  const shown = data?.peers ?? [];
  const model = useMemo(() => {
    if (!data) return null;
    const regions: MatchedRegion[][] = data.peers.map((p) => p.regions.map((r) => ({ file: data.mine.path, lines: r.lines, peerFile: p.entryPath, peerLines: r.peerLines, tokens: r.tokens })));
    return {
      anchors: regions.map(anchorsOf) as Anchors[],
      sections: sectionsForFile(
        data.peers.map((p, i) => ({ studentId: p.studentId, regions: regions[i] })),
        data.mine.path,
      ),
      mine: marksFor(data.peers.flatMap((p) => p.regions.map((r) => ({ lines: r.lines, peer: peerIds.indexOf(p.studentId) })))),
      theirs: data.peers.map((p) => marksFor(p.regions.map((r) => ({ lines: r.peerLines, peer: peerIds.indexOf(p.studentId) })))),
    };
  }, [data, peerIds]);

  // ── synchronised scrolling: column 0 is this student; every other column is mapped through the matched ranges
  const boxes = useRef<(HTMLDivElement | null)[]>([]);
  const expected = useRef<(number | null)[]>([]);
  // this student's line at the top of the view, kept in lines (not px) so it survives a zoom change
  const pivotLine = useRef<number | null>(null);
  const place = useCallback(
    (pivot: number, except: number | null) => {
      if (!model) return;
      pivotLine.current = pivot;
      boxes.current.forEach((box, c) => {
        if (!box || c === except) return;
        const line = c === 0 ? pivot : mapLine(model.anchors[c - 1] ?? [], pivot);
        const next = Math.round(scrollTopFor(line));
        const before = box.scrollTop;
        if (Math.abs(before - next) < 1) return;
        box.scrollTop = next;
        // only a real move fires a scroll event to swallow (the browser may clamp the value back to where it was)
        expected.current[c] = Math.abs(box.scrollTop - before) < 1 ? null : box.scrollTop;
      });
    },
    [model],
  );
  const handleScroll = (c: number) => {
    const box = boxes.current[c];
    if (!box || !model) return;
    if (expected.current[c] !== null && expected.current[c] !== undefined && Math.abs(box.scrollTop - (expected.current[c] as number)) < 1.5) {
      expected.current[c] = null;
      return;
    }
    const top = topLine(box);
    place(c === 0 ? top : mapLine(invertAnchors(model.anchors[c - 1] ?? []), top), c);
  };
  const goTo = useCallback(
    (index: number) => {
      const target = model?.sections[index];
      if (!target) return;
      setSection(index);
      place(Math.max(1, target.start - 2), null);
    },
    [model, place],
  );
  const step = useCallback(
    (dir: 1 | -1) => {
      if (!model) return;
      const current = section !== null ? model.sections[section] : null;
      const box = boxes.current[0];
      const from = current ? current.start : box ? Math.round(topLine(box)) + 2 + (dir === 1 ? 0 : 1) : null;
      const next = adjacentSection(model.sections, from, dir);
      if (next) goTo(model.sections.indexOf(next));
    },
    [model, section, goTo],
  );

  // open at the requested line (once per loaded comparison)
  useEffect(() => {
    if (!model) return;
    const line = wantedLine.current;
    wantedLine.current = null;
    const hit = line !== null ? model.sections.findIndex((s) => line >= s.start && line <= s.end) : -1;
    if (hit >= 0) goTo(hit);
    else if (line !== null) place(Math.max(1, line - 2), null);
    else if (model.sections.length > 0) goTo(0);
  }, [model, goTo, place]);

  // a zoom change keeps this student's top line (the last pivot) in place and re-aligns every column to it
  const zoom = useCodeZoom();
  const lastZoom = useRef(zoom);
  useLayoutEffect(() => {
    const before = lastZoom.current;
    if (before === zoom) return;
    lastZoom.current = zoom;
    const box = boxes.current[0];
    const pivot = pivotLine.current ?? (box ? (box.scrollTop - PAD_TOP) / codeMetrics(before).linePx + 1 : null);
    if (pivot !== null) place(Math.max(1, pivot), null);
  }, [zoom, place]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "]" && e.key !== "[") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof HTMLElement && (e.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName))) return;
      e.preventDefault();
      step(e.key === "]" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);

  const sections: CopySection[] = model?.sections ?? [];
  const files = data?.files.length ? data.files : [file];
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="compare-view">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-rule px-4 py-2">
        <label className="flex items-center gap-2 text-xs text-ink-2">
          File
          <NativeSelect
            className="max-w-72"
            aria-label="Shared file"
            data-testid="compare-file"
            value={files.includes(data?.mine.path ?? file) ? (data?.mine.path ?? file) : file}
            onChange={(e) => {
              setLoaded({ state: "loading" });
              setSection(null);
              setHintLine(null);
              setPeerFiles({});
              setFile(e.target.value);
            }}
          >
            {files.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </NativeSelect>
        </label>
        <ul className="flex flex-wrap items-center gap-1.5" aria-label="Students to compare" data-testid="compare-peers">
          {candidates.map((c) => {
            const on = peerIds.indexOf(c.studentId);
            const color = on >= 0 ? peerColor(on) : null;
            return (
              <li key={c.studentId}>
                <button
                  type="button"
                  aria-pressed={on >= 0}
                  onClick={() => toggle(c.studentId)}
                  disabled={on < 0 && peerIds.length >= MAX_COLUMNS_PEERS}
                  data-testid="compare-peer-toggle"
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-[var(--chip-radius)] border px-2 text-xs outline-none focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50",
                    color ? cn("border-current/30 font-medium", color.tint, color.text) : "border-rule bg-surface text-ink-2 hover:bg-sunken",
                  )}
                >
                  {color && <span aria-hidden className={cn("size-2 rounded-full", color.bar)} />}
                  {c.name}
                  <span className="font-mono text-ink-3">{percent(c.score)}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="ml-auto flex items-center gap-1.5">
          <CodeZoomControl className="mr-1" />
          <span className="text-xs text-ink-3 tabular-nums" aria-live="polite" data-testid="compare-section-state">
            {sections.length === 0 ? "No copied section" : section === null ? `${sections.length} copied section${sections.length === 1 ? "" : "s"}` : `Section ${section + 1} of ${sections.length}`}
          </span>
          <Button size="xs" variant="outline" onClick={() => step(-1)} disabled={sections.length === 0} data-testid="compare-prev" aria-label="Previous copied section">
            <ChevronUp aria-hidden /> Prev <Kbd>[</Kbd>
          </Button>
          <Button size="xs" variant="outline" onClick={() => step(1)} disabled={sections.length === 0} data-testid="compare-next" aria-label="Next copied section">
            <ChevronDown aria-hidden /> Next <Kbd>]</Kbd>
          </Button>
        </div>
      </div>
      {data && data.skipped.length > 0 && (
        <p role="note" data-testid="compare-skipped" className="border-b border-rule bg-sunken px-4 py-1.5 text-xs text-ink-2">
          No copy of this file to show for {data.skipped.map((id) => candidates.find((c) => c.studentId === id)?.name ?? `Student #${id}`).join(", ")} — their match is in another file.
        </p>
      )}
      {peerIds.length === 0 || loaded.state === "loading" ? (
        <p className="p-6 text-[0.8125rem] text-ink-3">Opening the files…</p>
      ) : loaded.state === "error" ? (
        <p role="alert" className="p-6 text-[0.8125rem] text-danger">
          {loaded.message}
        </p>
      ) : (
        model &&
        data && (
          <div className={cn("grid min-h-0 flex-1", shown.length === 1 ? "grid-cols-2" : shown.length === 2 ? "grid-cols-3" : "grid-cols-4")}>
            <Column
              title="This student"
              path={data.mine.path}
              text={data.mine.text}
              marks={model.mine}
              studentId="mine"
              scrollRef={(el) => {
                boxes.current[0] = el;
              }}
              onScroll={() => handleScroll(0)}
            />
            {shown.map((p, i) => (
              <Column
                key={p.studentId}
                title={`${p.name}${p.code ? ` · ${p.code}` : ""} · ${percent(p.score)}`}
                path={p.entryPath}
                text={p.text}
                marks={model.theirs[i]}
                swatch={peerColor(peerIds.indexOf(p.studentId))}
                studentId={p.studentId}
                fileSwitch={
                  p.options.length > 1 ? (
                    <NativeSelect
                      className="ml-auto max-w-[55%]"
                      aria-label={`${p.name}'s file`}
                      data-testid="compare-peer-file"
                      value={p.entryPath}
                      onChange={(e) => {
                        setLoaded({ state: "loading" });
                        setSection(null);
                        setPeerFiles((prev) => ({ ...prev, [p.studentId]: e.target.value }));
                      }}
                    >
                      {p.options.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </NativeSelect>
                  ) : undefined
                }
                scrollRef={(el) => {
                  boxes.current[i + 1] = el;
                }}
                onScroll={() => handleScroll(i + 1)}
              />
            ))}
          </div>
        )
      )}
      <p className="flex items-center gap-1.5 border-t border-rule px-4 py-1.5 text-[0.6875rem] text-ink-3">
        <Copy className="size-3" aria-hidden /> Possible copying — review. Matching code is tinted per student; the checker never changes a grade. Scrolling one column moves the others to the same section.
      </p>
    </div>
  );
}
