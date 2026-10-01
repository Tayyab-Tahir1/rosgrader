"use client";

import { ArrowLeft, ChevronLeft, ChevronRight, Download, FileCode2, Image as ImageIcon, ScanSearch, Terminal } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BuildLog } from "./BuildLog";
import { FileTreePane } from "./FileTreePane";
import { ReportPanel } from "./ReportPanel";
import { SimilarityPanel } from "./SimilarityPanel";
import { SourcePane } from "./SourcePane";
import { entryFor, type WsAnalysis, type WsEntry, type WsEvidence } from "./types";

export interface ReviewShellProps {
  /** `/review/<task>/<student>` — file routes hang off it. */
  base: string;
  queueHref: string;
  title: ReactNode;
  chips: ReactNode;
  nav: { prev: string | null; next: string | null; position: string };
  entries: WsEntry[];
  filesNote: string | null;
  analysis: WsAnalysis;
  /** Analysis progress / re-analyse strip. */
  runner: ReactNode;
  /** Right-hand panel below the report: points breakdown and the grading sheet. */
  panel: ReactNode;
  /** Full-width layout of the grading sheet replaces the three panes. */
  fullSheet?: ReactNode;
  /** Open this evidence (e.g. clicked in the grading sheet); `seq` changes on every request. */
  focus?: { path: string; line: number | null; seq: number } | null;
}

/** The review workspace: file tree · code / screenshots / build log / similarity · report + grading sheet. */
export function ReviewShell(props: ReviewShellProps) {
  const { entries, analysis } = props;
  const firstFile = useMemo(() => entries.find((e) => e.flag === "fail") ?? entries.find((e) => /\.py$/.test(e.path)) ?? entries.find((e) => e.kind === "text") ?? null, [entries]);
  const [file, setFile] = useState<WsEntry | null>(firstFile);
  const [picked, setPicked] = useState(false);
  // Until the grader picks a file, follow the best default (the tree and flags arrive with the report).
  const [defaultPath, setDefaultPath] = useState(firstFile?.path ?? null);
  if (!picked && (firstFile?.path ?? null) !== defaultPath) {
    setDefaultPath(firstFile?.path ?? null);
    setFile(firstFile);
  }
  const [line, setLine] = useState<number | undefined>();
  const [tab, setTab] = useState("code");
  const images = entries.filter((e) => e.kind === "image");
  const flagged = analysis.similarity.filter((s) => s.level !== "none").length;

  const [seen, setSeen] = useState(0);
  const [drawer, setDrawer] = useState(false);
  if (props.focus && props.focus.seq !== seen) {
    // adjust state during render (React's recommended pattern for "reset on prop change")
    setSeen(props.focus.seq);
    const hit = entryFor(entries, props.focus.path);
    if (hit) {
      setFile(hit);
      setLine(props.focus.line ?? undefined);
      setTab(hit.kind === "image" ? "screens" : "code");
      // the full sheet hides the code pane: evidence opens in a drawer over it
      if (props.fullSheet) setDrawer(true);
    }
  }

  const openEvidence = (e: WsEvidence) => {
    const hit = entryFor(entries, e.path);
    if (!hit) return;
    setPicked(true);
    setFile(hit);
    setLine(e.line ?? undefined);
    setTab(hit.kind === "image" ? "screens" : "code");
  };
  const select = (e: WsEntry) => {
    setPicked(true);
    setFile(e);
    setLine(undefined);
    setTab(e.kind === "image" ? "screens" : "code");
  };

  return (
    <div className="relative flex h-[calc(100dvh-var(--bar-h)-2.5rem-1px)] min-h-[36rem] flex-col overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-rule bg-surface px-4 py-2.5">
        <Link href={props.queueHref} className="inline-flex items-center gap-1 text-[0.8125rem] text-ink-2 hover:text-ink">
          <ArrowLeft className="size-4" aria-hidden /> Queue
        </Link>
        <div className="flex min-w-0 items-baseline gap-2">{props.title}</div>
        <div className="flex flex-wrap items-center gap-1.5">{props.chips}</div>
        <div className="ml-auto flex items-center gap-1.5">
          {props.nav.prev ? (
            <Button asChild variant="ghost" size="icon-sm" aria-label="Previous student">
              <Link href={props.nav.prev}>
                <ChevronLeft />
              </Link>
            </Button>
          ) : (
            <Button variant="ghost" size="icon-sm" aria-label="Previous student" disabled>
              <ChevronLeft />
            </Button>
          )}
          <span className="font-mono text-xs text-ink-3 tabular-nums">{props.nav.position}</span>
          {props.nav.next ? (
            <Button asChild variant="ghost" size="icon-sm" aria-label="Next student">
              <Link href={props.nav.next}>
                <ChevronRight />
              </Link>
            </Button>
          ) : (
            <Button variant="ghost" size="icon-sm" aria-label="Next student" disabled>
              <ChevronRight />
            </Button>
          )}
          <Button asChild variant="outline" size="sm">
            <a href={`${props.base}/original`} aria-label="Download original submission" download>
              <Download aria-hidden /> <span className="max-xl:hidden">Download original</span>
            </a>
          </Button>
        </div>
      </div>
      {props.fullSheet ? (
        <div className="relative min-h-0 flex-1 overflow-auto bg-bg">
          {props.fullSheet}
          <Dialog open={drawer && Boolean(file)} onOpenChange={setDrawer}>
            <DialogContent
              className="top-0 right-0 left-auto grid h-dvh max-w-3xl translate-x-0 translate-y-0 grid-rows-[auto_minmax(0,1fr)] gap-0 rounded-none p-0"
              data-testid="evidence-drawer"
            >
              <DialogHeader className="border-b border-rule px-4 py-3">
                <DialogTitle className="font-mono text-[0.8125rem]">
                  {file?.path}
                  {line ? `:${line}` : ""}
                </DialogTitle>
                <DialogDescription className="sr-only">Evidence for the selected grading-sheet row</DialogDescription>
              </DialogHeader>
              <div className="relative min-h-0 overflow-auto">
                {file?.kind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element -- same-origin, auth-checked route
                  <img src={`${props.base}/file?path=${encodeURIComponent(file.path)}`} alt={`Screenshot ${file.path}`} className="w-full object-contain p-4" />
                ) : (
                  <SourcePane base={props.base} entry={file} line={line} />
                )}
              </div>
            </DialogContent>
          </Dialog>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_22rem] lg:grid-cols-[12rem_minmax(0,1fr)_24rem] 2xl:grid-cols-[14rem_minmax(0,1fr)_27rem]">
          <aside className="relative min-h-0 overflow-auto border-r border-rule bg-bg max-lg:hidden" aria-label="Files">
            <p className="px-3 pt-3 pb-1 text-xs font-medium text-ink-3">{props.filesNote ?? `Submission · ${entries.length} files`}</p>
            <FileTreePane entries={entries} selected={file?.path ?? null} onSelect={select} />
          </aside>
          <Tabs value={tab} onValueChange={setTab} className="relative min-h-0 bg-surface">
            <TabsList className="overflow-x-auto px-2 [&>button]:shrink-0">
              <TabsTrigger value="code">
                <FileCode2 aria-hidden /> Code
              </TabsTrigger>
              <TabsTrigger value="screens" title="Screenshots">
                <ImageIcon aria-hidden /> <span className="max-xl:sr-only">Screenshots</span> <span className="font-mono text-xs text-ink-3">{images.length}</span>
              </TabsTrigger>
              <TabsTrigger value="build" title="Build log">
                <Terminal aria-hidden /> <span className="max-xl:sr-only">Build log</span>
              </TabsTrigger>
              <TabsTrigger value="similarity" title="Similarity">
                <ScanSearch aria-hidden /> <span className="max-xl:sr-only">Similarity</span> {flagged > 0 && <span className="rounded-[var(--p-radius-1)] bg-warn-bg px-1 font-mono text-xs text-warn">{flagged}</span>}
              </TabsTrigger>
              <span className="ml-auto min-w-0 self-center truncate px-2 font-mono text-xs text-ink-3 max-lg:hidden">{tab === "code" ? file?.path : ""}</span>
            </TabsList>
            <TabsContent value="code" className="min-h-0 overflow-hidden">
              <SourcePane base={props.base} entry={file && file.kind !== "image" ? file : null} line={line} />
            </TabsContent>
            <TabsContent value="screens" className="relative min-h-0 overflow-auto p-4">
              {images.length === 0 ? (
                <p className="text-[0.8125rem] text-ink-3">No screenshots in this submission.</p>
              ) : (
                <div className="grid gap-4 xl:grid-cols-2">
                  {images.map((img) => (
                    <figure key={img.path} className="border border-rule">
                      {/* eslint-disable-next-line @next/next/no-img-element -- same-origin, auth-checked route */}
                      <img src={`${props.base}/file?path=${encodeURIComponent(img.path)}`} alt={`Screenshot ${img.path}`} className="w-full object-contain" loading="lazy" />
                      <figcaption className="border-t border-rule px-2 py-1 font-mono text-xs text-ink-2">{img.path}</figcaption>
                    </figure>
                  ))}
                </div>
              )}
            </TabsContent>
            <TabsContent value="build" className="relative min-h-0 overflow-auto">
              <BuildLog build={analysis.build} />
            </TabsContent>
            <TabsContent value="similarity" className="relative min-h-0 overflow-auto">
              <SimilarityPanel base={props.base} hits={analysis.similarity} below={analysis.similarityBelow} entries={entries} />
            </TabsContent>
          </Tabs>
          <aside className="relative min-h-0 overflow-auto border-l border-rule bg-surface" aria-label="Report and grading sheet">
            {props.runner}
            {analysis.state === "done" && <ReportPanel checks={analysis.checks} onEvidence={openEvidence} />}
            {props.panel}
          </aside>
        </div>
      )}
    </div>
  );
}
