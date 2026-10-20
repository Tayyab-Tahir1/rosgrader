"use client";

import { ArrowLeft, ChevronLeft, ChevronRight, Download, FileCode2, FolderTree, Images, ScanSearch, Terminal } from "lucide-react";
import Link from "next/link";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { CopyPopup } from "@/components/similarity/CopyPopup";
import { type CompareRequest, MAX_COLUMNS_PEERS, strongestPeers } from "@/components/similarity/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { bestFile, copyCountsByPath, firstMatch, type PeerMatch, peersForFile, sectionsForFile } from "@/lib/checker-client/regions";
import { BuildLog } from "./BuildLog";
import { fileUrl } from "./file-url";
import { FileTreePane } from "./FileTreePane";
import { ImageLightbox, type LightboxImage } from "./ImageLightbox";
import { PaneResizer } from "./PaneResizer";
import { clampPane, DEFAULT_PANES, formatPanes, MIN_MAIN, PANES_COOKIE, type PaneSizes } from "./panes";
import { ReportPanel } from "./ReportPanel";
import { SimilarityPanel } from "./SimilarityPanel";
import { ShotImage } from "./ShotImage";
import { type FileCopyInfo, SourcePane } from "./SourcePane";
import { entryFor, type WsAnalysis, type WsEntry, type WsEvidence } from "./types";
import { VideoPlayer } from "./VideoPlayer";

export interface ReviewShellProps {
  /** `/review/<task>/<student>` — file routes hang off it. */
  base: string;
  queueHref: string;
  title: ReactNode;
  chips: ReactNode;
  nav: { prev: string | null; next: string | null; position: string };
  entries: WsEntry[];
  filesNote: string | null;
  /** Shown above the tree: archives that were not opened (password, unsafe…), what admins should install. */
  filesNotices?: string[];
  /** The open-time download (progress / error strip under the header). */
  filesStatus?: ReactNode;
  analysis: WsAnalysis;
  /** Analysis progress / re-analyse strip. */
  runner: ReactNode;
  /** Right-hand panel below the report: points breakdown and the grading sheet. */
  panel: ReactNode;
  /** Full-width layout of the grading sheet replaces the three panes. */
  fullSheet?: ReactNode;
  /** Open this evidence (e.g. clicked in the grading sheet); `seq` changes on every request. */
  focus?: { path: string; line: number | null; seq: number } | null;
  /** Open the compare view (notice bar, section popovers, first-open pop-up). */
  onCompare: (request: CompareRequest) => void;
  /** The submission version the files belong to: lets the browser keep them (S36). */
  fileVersion?: string | null;
  /** Pane widths the person chose (the panes cookie); defaults when absent. */
  initialPanes?: PaneSizes;
}

/** The review workspace: file tree · code / media (screenshots and videos) / build log / similarity · report + grading sheet. */

const isMedia = (e: WsEntry) => e.kind === "image" || e.kind === "video";

export function ReviewShell(props: ReviewShellProps) {
  const { entries, analysis, onCompare } = props;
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
  const [jump, setJump] = useState<{ path: string; line: number; seq: number } | null>(null);
  const images = useMemo(() => entries.filter((e) => e.kind === "image"), [entries]);
  // S47: screen recordings play in the Media tab, next to the screenshots
  const videos = useMemo(() => entries.filter((e) => e.kind === "video"), [entries]);
  const mediaPane = useRef<HTMLDivElement>(null);
  const v = props.fileVersion ?? null;
  const shots = useMemo<LightboxImage[]>(
    () => images.map((img) => ({ path: img.path, preview: fileUrl(props.base, img.path, { v, w: 1600 }), full: fileUrl(props.base, img.path, { v }) })),
    [images, props.base, v],
  );
  // S36: a screenshot opens full screen; null = closed
  const [shot, setShot] = useState<number | null>(null);
  const openShot = (path: string) => {
    const i = images.findIndex((img) => img.path === path);
    if (i >= 0) setShot(i);
  };

  // S36: resizable panes — widths in px once dragged (null = the layout default), saved in a cookie
  const [panes, setPanes] = useState<PaneSizes>(props.initialPanes ?? DEFAULT_PANES);
  // the newest widths, for saving when a drag ends (the last move may not have rendered yet)
  const latestPanes = useRef(panes);
  const grid = useRef<HTMLDivElement>(null);
  const filesAside = useRef<HTMLElement>(null);
  const sheetAside = useRef<HTMLElement>(null);
  const widthOf = (el: HTMLElement | null) => el?.getBoundingClientRect().width ?? 0;
  const savePanes = (next: PaneSizes) => {
    document.cookie = `${PANES_COOKIE}=${formatPanes(next)}; path=/; max-age=31536000; samesite=lax`;
  };
  const resize = (which: keyof PaneSizes, px: number, done: boolean) => {
    // the code / screenshots column keeps at least MIN_MAIN px
    const total = widthOf(grid.current);
    const other = which === "files" ? widthOf(sheetAside.current) : widthOf(filesAside.current);
    const room = total > 0 ? total - other - MIN_MAIN : px;
    const next = { ...latestPanes.current, [which]: clampPane(which, Math.min(px, room)) };
    latestPanes.current = next;
    setPanes(next);
    if (done) savePanes(next);
  };
  const resetPane = (which: keyof PaneSizes) => {
    const next = { ...latestPanes.current, [which]: null };
    latestPanes.current = next;
    setPanes(next);
    savePanes(next);
  };
  const paneVars = { "--files-w": panes.files ? `${panes.files}px` : undefined, "--sheet-w": panes.sheet ? `${panes.sheet}px` : undefined } as CSSProperties;
  const similar = useMemo(() => analysis.similarity.filter((s) => s.level !== "none" && !s.stale), [analysis.similarity]);
  const resubmitted = useMemo(() => analysis.similarity.filter((s) => s.level !== "none" && s.stale), [analysis.similarity]);
  const flagged = similar.length;

  // ── copy review: which files and lines match other students
  const matches = useMemo<PeerMatch[]>(() => similar.map((s) => ({ studentId: s.studentId, sharedFiles: s.sharedFiles, regions: s.regions })), [similar]);
  const textPaths = useMemo(() => entries.filter((e) => e.kind === "text").map((e) => e.path), [entries]);
  const copyCounts = useMemo(() => copyCountsByPath(matches, textPaths), [matches, textPaths]);
  const fileCopy = useMemo<FileCopyInfo | undefined>(() => {
    if (!file || file.kind !== "text") return undefined;
    const ids = new Set(peersForFile(matches, file.path));
    if (ids.size === 0) return undefined;
    const path = file.path;
    return {
      peers: similar.filter((s) => ids.has(s.studentId)),
      sections: sectionsForFile(matches, path),
      onCompare: (peers, at) => onCompare({ peers, file: path, line: at }),
    };
  }, [file, matches, similar, onCompare]);
  const showMatch = (path: string, at: number | null) => {
    const hit = entryFor(entries, path);
    if (!hit) return;
    setPicked(true);
    setFile(hit);
    setLine(undefined);
    setTab("code");
    setJump(at ? (j) => ({ path: hit.path, line: at, seq: (j?.seq ?? 0) + 1 }) : null);
    if (props.fullSheet) setDrawer(true);
  };
  const compareAll = () => {
    const wanted = bestFile(matches);
    const hit = wanted ? entryFor(entries, wanted) : undefined;
    if (wanted) onCompare({ peers: strongestPeers(similar, MAX_COLUMNS_PEERS).map((s) => s.studentId), file: hit?.path ?? wanted, line: null });
  };
  const popupFiles = copyCounts.size || new Set(similar.flatMap((s) => s.sharedFiles)).size;

  const [seen, setSeen] = useState(0);
  const [drawer, setDrawer] = useState(false);
  // below lg the tree has no column: the Files button opens it in a dialog
  const [filesOpen, setFilesOpen] = useState(false);
  if (props.focus && props.focus.seq !== seen) {
    // adjust state during render (React's recommended pattern for "reset on prop change")
    setSeen(props.focus.seq);
    const hit = entryFor(entries, props.focus.path);
    if (hit) {
      setJump(null);
      setFile(hit);
      setLine(props.focus.line ?? undefined);
      setTab(isMedia(hit) ? "media" : "code");
      if (hit.kind === "image" && !props.fullSheet) openShot(hit.path);
      // the full sheet hides the code pane: evidence opens in a drawer over it
      if (props.fullSheet) setDrawer(true);
    }
  }

  const openEvidence = (e: WsEvidence) => {
    const hit = entryFor(entries, e.path);
    if (!hit) return;
    setJump(null);
    setPicked(true);
    setFile(hit);
    setLine(e.line ?? undefined);
    setTab(isMedia(hit) ? "media" : "code");
    if (hit.kind === "image") openShot(hit.path);
  };
  const select = (e: WsEntry) => {
    setJump(null);
    setPicked(true);
    setFile(e);
    setLine(undefined);
    setTab(isMedia(e) ? "media" : "code");
    setFilesOpen(false);
    if (e.kind === "image") openShot(e.path);
  };

  // a video picked in the tree (or from evidence) is scrolled to in the Media tab
  const videoPath = tab === "media" && file?.kind === "video" ? file.path : null;
  useEffect(() => {
    if (!videoPath) return;
    mediaPane.current?.querySelector(`[data-path="${CSS.escape(videoPath)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [videoPath]);

  const filesPane = (
    <>
      <p className="px-3 pt-3 pb-1 text-xs font-medium text-ink-3">{props.filesNote ?? `Submission · ${entries.length} files`}</p>
      {props.filesNotices?.map((n) => (
        <p key={n} role="note" data-testid="files-notice" className="mx-3 my-1 rounded-[var(--p-radius-1)] border border-warn/40 bg-warn-bg px-2 py-1 text-xs text-warn">
          {n}
        </p>
      ))}
      <FileTreePane entries={entries} selected={file?.path ?? null} onSelect={select} copyCounts={copyCounts} />
    </>
  );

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
      {props.filesStatus}
      {resubmitted.length > 0 && (
        <p role="note" data-testid="copy-stale" className="border-b border-warn/30 bg-warn-bg px-4 py-1.5 text-xs text-warn">
          Peer resubmitted — re-analyse to compare: {resubmitted.map((s) => s.name).join(", ")}. Their earlier match is not shown until the analysis is run again.
        </p>
      )}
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
                {file?.kind === "video" ? (
                  <div className="p-4">
                    <VideoPlayer key={`${file.path}\0${v}`} base={props.base} path={file.path} version={v} size={file.size} />
                  </div>
                ) : file?.kind === "image" ? (
                  <button type="button" className="block w-full cursor-zoom-in p-4" onClick={() => openShot(file.path)} aria-label={`Open screenshot ${file.path} full screen`}>
                    <ShotImage src={fileUrl(props.base, file.path, { v, w: 1600 })} alt={`Screenshot ${file.path}`} className="w-full object-contain" eager />
                  </button>
                ) : (
                  <SourcePane base={props.base} version={v} entry={file} line={line} copy={fileCopy} scrollTo={jump && jump.path === file?.path ? jump : null} />
                )}
              </div>
            </DialogContent>
          </Dialog>
        </div>
      ) : (
        <div
          ref={grid}
          style={paneVars}
          data-testid="workspace-grid"
          className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_0_min(var(--sheet-w,22rem),45vw)] max-md:grid-cols-1 max-md:grid-rows-[minmax(22rem,62dvh)_auto] max-md:overflow-y-auto lg:grid-cols-[min(var(--files-w,12rem),22vw)_0_minmax(0,1fr)_0_min(var(--sheet-w,24rem),40vw)] 2xl:grid-cols-[min(var(--files-w,14rem),22vw)_0_minmax(0,1fr)_0_min(var(--sheet-w,27rem),40vw)]"
        >
          <aside ref={filesAside} className="relative min-h-0 overflow-auto border-r border-rule bg-bg max-lg:hidden" aria-label="Files">
            {filesPane}
          </aside>
          <PaneResizer
            pane="files"
            edge="start"
            label="Resize the file list"
            width={panes.files}
            measure={() => widthOf(filesAside.current)}
            onResize={(px, done) => resize("files", px, done)}
            onCommit={() => savePanes(latestPanes.current)}
            onReset={() => resetPane("files")}
            className="max-lg:hidden"
          />
          <Dialog open={filesOpen} onOpenChange={setFilesOpen}>
            <DialogContent className="top-0 left-0 grid h-dvh max-w-sm translate-x-0 translate-y-0 grid-rows-[auto_minmax(0,1fr)] gap-0 rounded-none p-0 lg:hidden" data-testid="files-dialog">
              <DialogHeader className="border-b border-rule px-4 py-3">
                <DialogTitle className="text-[0.8125rem]">Files</DialogTitle>
                <DialogDescription className="sr-only">The submission&apos;s files; pick one to open it</DialogDescription>
              </DialogHeader>
              <div className="min-h-0 overflow-auto bg-bg">{filesPane}</div>
            </DialogContent>
          </Dialog>
          <Tabs value={tab} onValueChange={setTab} className="relative min-h-0 bg-surface">
            <TabsList className="overflow-x-auto px-2 [&>button]:shrink-0">
              <Button type="button" variant="ghost" size="xs" className="mr-1 self-center lg:hidden" onClick={() => setFilesOpen(true)} data-testid="files-button" aria-haspopup="dialog">
                <FolderTree aria-hidden /> Files <span className="font-mono text-xs text-ink-3">{entries.length}</span>
              </Button>
              <TabsTrigger value="code">
                <FileCode2 aria-hidden /> Code
              </TabsTrigger>
              <TabsTrigger value="media" title="Media: screenshots and videos">
                <Images aria-hidden /> <span className="max-xl:sr-only">Media</span> <span className="font-mono text-xs text-ink-3">{images.length + videos.length}</span>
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
              <SourcePane base={props.base} version={v} entry={file && !isMedia(file) ? file : null} line={line} copy={fileCopy} scrollTo={jump && jump.path === file?.path ? jump : null} />
            </TabsContent>
            <TabsContent value="media" ref={mediaPane} className="relative min-h-0 overflow-auto p-4">
              {images.length + videos.length === 0 ? (
                <p className="text-[0.8125rem] text-ink-3">No screenshots or videos in this submission.</p>
              ) : (
                <div className="grid gap-6">
                  {videos.length > 0 && (
                    <section aria-label="Videos" data-testid="media-videos" className="grid gap-3">
                      {images.length > 0 && <MediaHeading label="Videos" count={videos.length} />}
                      <div className="grid gap-4 2xl:grid-cols-2">
                        {videos.map((vid) => (
                          <VideoPlayer key={`${vid.path}\0${v}`} base={props.base} path={vid.path} version={v} size={vid.size} selected={file?.path === vid.path} />
                        ))}
                      </div>
                    </section>
                  )}
                  {images.length > 0 && (
                    <section aria-label="Screenshots" className="grid gap-3">
                      {videos.length > 0 && <MediaHeading label="Screenshots" count={images.length} />}
                      <div className="grid gap-4 xl:grid-cols-2">
                        {images.map((img, i) => (
                          <figure key={img.path} className={`min-w-0 border ${file?.path === img.path ? "border-accent" : "border-rule"}`}>
                            <button
                              type="button"
                              className="block w-full cursor-zoom-in transition-opacity hover:opacity-90"
                              onClick={() => setShot(i)}
                              aria-label={`Open screenshot ${img.path} full screen`}
                              data-testid="screenshot-open"
                            >
                              <ShotImage src={fileUrl(props.base, img.path, { v, w: 1200 })} alt={`Screenshot ${img.path}`} className="w-full object-contain" eager={i < 2} />
                            </button>
                            <figcaption className="truncate border-t border-rule px-2 py-1 font-mono text-xs text-ink-2" title={img.path}>
                              {img.path}
                            </figcaption>
                          </figure>
                        ))}
                      </div>
                    </section>
                  )}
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
          <PaneResizer
            pane="sheet"
            edge="end"
            label="Resize the grading sheet"
            width={panes.sheet}
            measure={() => widthOf(sheetAside.current)}
            onResize={(px, done) => resize("sheet", px, done)}
            onCommit={() => savePanes(latestPanes.current)}
            onReset={() => resetPane("sheet")}
            className="max-md:hidden"
          />
          <aside ref={sheetAside} className="relative min-h-0 overflow-auto border-l border-rule bg-surface max-md:overflow-visible max-md:border-t max-md:border-l-0" aria-label="Report and grading sheet">
            {props.runner}
            {analysis.state === "done" && <ReportPanel checks={analysis.checks} onEvidence={openEvidence} />}
            {props.panel}
          </aside>
        </div>
      )}
      <ImageLightbox images={shots} index={shot} onIndex={setShot} onClose={() => setShot(null)} />
      {analysis.state === "done" && flagged > 0 && (
        <CopyPopup
          base={props.base}
          signature={`${analysis.finishedAt ?? ""}:${similar.map((x) => x.studentId).sort((a, b) => a - b).join(",")}`}
          students={flagged}
          files={popupFiles}
          onShowFirst={() => {
            const first = firstMatch(matches, textPaths);
            if (first) showMatch(first.file, first.line);
          }}
          onCompareAll={compareAll}
        />
      )}
    </div>
  );
}

function MediaHeading({ label, count }: { label: string; count: number }) {
  return (
    <h3 className="flex items-baseline gap-2 border-b border-rule pb-1 text-xs font-semibold tracking-wide text-ink-2 uppercase">
      {label} <span className="font-mono font-normal text-ink-3">{count}</span>
    </h3>
  );
}
