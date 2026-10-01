"use client";

import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { CodeViewer } from "@/components/review/CodeViewer";
import type { WsEntry } from "./types";

/** Code (line anchors from evidence) or image of one submission file, fetched from the review's file route. */
export function SourcePane({ base, entry, line }: { base: string; entry: WsEntry | null; line?: number }) {
  const [state, setState] = useState<{ path: string; text?: string; error?: string } | null>(null);
  const url = entry ? `${base}/file?path=${encodeURIComponent(entry.path)}` : null;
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
        {/* eslint-disable-next-line @next/next/no-img-element -- same-origin, auth-checked route; not a static asset */}
        <img src={url} alt={`Screenshot ${entry.path}`} className="max-h-[70vh] max-w-full object-contain" />
        <figcaption className="border-t border-rule px-2 py-1 font-mono text-xs text-ink-2">{entry.path}</figcaption>
      </figure>
    );
  }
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
  return <CodeViewer path={entry.path} source={state.text ?? ""} highlightLine={line} />;
}
