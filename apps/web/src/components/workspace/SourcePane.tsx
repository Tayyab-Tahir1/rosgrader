"use client";

import { Download } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { CopyNotice } from "@/components/similarity/CopyNotice";
import type { CopyPeer } from "@/components/similarity/types";
import { CodeViewer } from "@/components/review/CodeViewer";
import type { CopySection } from "@/lib/checker-client/regions";
import { CopyCodeViewer } from "./CopyCodeViewer";
import { fileUrl } from "./file-url";
import { ShotImage } from "./ShotImage";
import type { WsEntry } from "./types";
import { VideoPlayer } from "./VideoPlayer";

/** Copy review of the open file: who matches it, where, and how to compare. */
export interface FileCopyInfo {
  peers: CopyPeer[];
  sections: CopySection[];
  onCompare: (peers: number[], line: number | null) => void;
}

/**
 * Code (line anchors from evidence), image or video of one submission file, fetched from the review's file route. A file
 * that matches other students gets a notice bar and its copied sections highlighted.
 */
export function SourcePane({
  base,
  version = null,
  entry,
  line,
  copy,
  scrollTo,
}: {
  base: string;
  /** The submission version: lets the browser keep the file (S36). */
  version?: string | null;
  entry: WsEntry | null;
  line?: number;
  copy?: FileCopyInfo;
  scrollTo?: { line: number; seq: number } | null;
}) {
  const [state, setState] = useState<{ path: string; text?: string; error?: string } | null>(null);
  const peerMap = useMemo(() => new Map((copy?.peers ?? []).map((p) => [p.studentId, p])), [copy?.peers]);
  const url = entry ? fileUrl(base, entry.path, { v: version }) : null;
  useEffect(() => {
    if (!entry || entry.kind !== "text" || !url) return;
    let cancelled = false;
    fetch(url)
      .then(async (r) => (r.ok ? { path: entry.path, text: await r.text() } : { path: entry.path, error: ((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Could not open the file" }))
      .then((s) => !cancelled && setState(s))
      .catch(() => !cancelled && setState({ path: entry.path, error: "Could not open the file" }));
    return () => {
      cancelled = true;
    };
  }, [entry, url]);

  if (!entry || !url) return <p className="p-6 text-[0.8125rem] text-ink-3">Choose a file on the left.</p>;
  if (entry.kind === "image") {
    return (
      <figure className="m-4 inline-block max-w-full border border-rule">
        <ShotImage src={fileUrl(base, entry.path, { v: version, w: 1600 })} alt={`Screenshot ${entry.path}`} className="max-h-[70vh] max-w-full object-contain" eager />
        <figcaption className="border-t border-rule px-2 py-1 font-mono text-xs text-ink-2">{entry.path}</figcaption>
      </figure>
    );
  }
  if (entry.kind === "video") return <div className="p-4"><VideoPlayer key={`${entry.path}\0${version}`} base={base} path={entry.path} version={version} size={entry.size} /></div>;
  if (entry.kind === "binary") {
    return (
      <p className="flex items-center gap-2 p-6 text-[0.8125rem] text-ink-2">
        No preview for this file type.
        <a href={url} className="inline-flex items-center gap-1 text-accent hover:underline">
          <Download className="size-4" aria-hidden /> Download
        </a>
      </p>
    );
  }
  if (!state || state.path !== entry.path) return <p className="p-6 text-[0.8125rem] text-ink-3">Opening {entry.path}…</p>;
  if (state.error) return <p className="p-6 text-[0.8125rem] text-danger">{state.error}</p>;
  if (!copy || copy.peers.length === 0) return <CodeViewer path={entry.path} source={state.text ?? ""} highlightLine={line} />;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <CopyNotice peers={copy.peers} onCompare={(ids) => copy.onCompare(ids, null)} />
      <div className="min-h-0 flex-1">
        {copy.sections.length > 0 ? (
          <CopyCodeViewer
            path={entry.path}
            source={state.text ?? ""}
            highlightLine={line}
            scrollTo={scrollTo}
            sections={copy.sections}
            peers={peerMap}
            onCompare={(request) => copy.onCompare(request.peers, request.line)}
          />
        ) : (
          <CodeViewer path={entry.path} source={state.text ?? ""} highlightLine={line} />
        )}
      </div>
    </div>
  );
}
