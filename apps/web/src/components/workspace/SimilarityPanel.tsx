"use client";

import { GitCompareArrows, ScanSearch } from "lucide-react";
import { useRef, useState } from "react";
import { StatusChip } from "@/components/status/StatusChip";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { sideBySide } from "@/lib/checker-client/diff";
import { cn } from "@/lib/utils";
import type { WsEntry, WsSimilarity } from "./types";

interface Pair {
  peer: WsSimilarity;
  file: string;
}

type Loaded = { theirs: string; theirsPath: string; mine: string; minePath: string } | { error: string };

function Diff({ loaded, peerName }: { loaded: Loaded; peerName: string }) {
  if ("error" in loaded) return <p className="text-[0.8125rem] text-danger">{loaded.error}</p>;
  const { rows, truncated, sameLines } = sideBySide(loaded.theirs, loaded.mine);
  return (
    <div className="grid gap-2">
      <p className="text-xs text-ink-2">
        {sameLines} matching line{sameLines === 1 ? "" : "s"} highlighted{truncated && " · long files: first 1500 lines only"}.
      </p>
      <div className="max-h-[65vh] overflow-auto rounded-[var(--panel-radius)] border border-rule" data-testid="side-by-side">
        <table className="w-full border-collapse font-mono text-[0.72rem] leading-5">
          <thead className="sticky top-0 bg-sunken text-left text-xs">
            <tr>
              <th className="w-1/2 border-r border-rule px-2 py-1 font-medium">
                {peerName} · {loaded.theirsPath}
              </th>
              <th className="w-1/2 px-2 py-1 font-medium">This student · {loaded.minePath}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className={cn(r.same && "bg-warn-bg/70")}>
                <td className="border-r border-rule px-2 align-top whitespace-pre-wrap">
                  {r.left && (
                    <>
                      <span className="mr-2 inline-block w-8 text-right text-ink-3 select-none">{r.left.n}</span>
                      {r.left.text}
                    </>
                  )}
                </td>
                <td className="px-2 align-top whitespace-pre-wrap">
                  {r.right && (
                    <>
                      <span className="mr-2 inline-block w-8 text-right text-ink-3 select-none">{r.right.n}</span>
                      {r.right.text}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The files a flagged peer offers: those its regions name (base names), or the shared names when it has no regions. */
function panelFiles(hit: WsSimilarity): string[] {
  if (hit.regions.length === 0) return hit.sharedFiles;
  return [...new Set(hit.regions.map((r) => r.file.slice(r.file.lastIndexOf("/") + 1)))].sort();
}

/**
 * "High similarity — review": flagged students with their shared files; each file opens a side-by-side diff
 * (theirs vs this student's) with the matching regions highlighted. Neutral wording — never a verdict.
 */
export function SimilarityPanel({ base, hits, below, entries }: { base: string; hits: WsSimilarity[]; below: number; entries: WsEntry[] }) {
  const [pair, setPair] = useState<Pair | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const flagged = hits.filter((h) => h.level !== "none");

  // only the latest click may fill the pane (responses can arrive out of order)
  const latest = useRef(0);
  const open = async (p: Pair) => {
    const seq = ++latest.current;
    setPair(p);
    setLoaded(null);
    const mineEntry = entries.find((e) => e.kind === "text" && (e.path === p.file || e.path.endsWith(`/${p.file}`)));
    try {
      const [theirsRes, mineRes] = await Promise.all([
        fetch(`${base}/peer?peer=${p.peer.studentId}&file=${encodeURIComponent(p.file)}`),
        mineEntry ? fetch(`${base}/file?path=${encodeURIComponent(mineEntry.path)}`) : Promise.resolve(null),
      ]);
      if (!theirsRes.ok) throw new Error(((await theirsRes.json().catch(() => ({}))) as { error?: string }).error ?? "Could not open their file");
      const theirs = (await theirsRes.json()) as { entryPath: string; text: string };
      const mine = mineRes?.ok ? await mineRes.text() : "";
      if (seq !== latest.current) return;
      setLoaded({ theirs: theirs.text, theirsPath: theirs.entryPath, mine, minePath: mineEntry?.path ?? "(not in this submission)" });
    } catch (error) {
      if (seq !== latest.current) return;
      setLoaded({ error: error instanceof Error ? error.message : "Could not open the files" });
    }
  };

  return (
    <section aria-labelledby="similarity-title" className="p-4" data-testid="similarity-panel">
      <h2 id="similarity-title" className="flex items-center gap-1.5 text-[0.8125rem] font-semibold">
        <ScanSearch className="size-4 text-ink-3" aria-hidden /> Similarity
      </h2>
      {flagged.length === 0 ? (
        <p className="mt-1 text-[0.8125rem] text-ink-2">No other submission of this task is notably similar{below ? " (all below the task's threshold)" : ""}.</p>
      ) : (
        <>
          <p className="mt-1 text-xs text-ink-2">High similarity — review. The checker never changes a grade for this.</p>
          <ul className="mt-2 grid gap-2">
            {flagged.map((h) => (
              <li key={h.studentId} className="rounded-[var(--panel-radius)] border border-rule bg-surface px-3 py-2" data-testid="similar-student">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[0.8125rem] font-medium">
                    {h.name} <span className="font-mono text-xs font-normal text-ink-3">{h.code}</span>
                  </span>
                  <StatusChip status={h.level === "strong" ? "fail" : "warn"} label={`${Math.round(h.score * 100)}%`} />
                </div>
                {h.stale && (
                  <p className="mt-1 text-xs text-warn" data-testid="similar-stale">
                    Peer resubmitted — re-analyse to compare
                  </p>
                )}
                <p className="mt-1 flex flex-wrap gap-1.5">
                  {panelFiles(h).map((f) => (
                    <button
                      key={f}
                      type="button"
                      disabled={h.stale}
                      onClick={() => open({ peer: h, file: f })}
                      className="inline-flex items-center gap-1 rounded-[var(--p-radius-1)] border border-rule px-1.5 py-0.5 font-mono text-[0.6875rem] text-accent hover:border-accent/50 hover:bg-accent-soft disabled:cursor-not-allowed disabled:border-rule disabled:text-ink-3 disabled:hover:bg-transparent"
                    >
                      <GitCompareArrows className="size-3" aria-hidden /> {f}
                    </button>
                  ))}
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
      <Dialog open={pair !== null} onOpenChange={(o) => !o && setPair(null)}>
        <DialogContent className="max-w-6xl">
          <DialogHeader>
            <DialogTitle>
              {pair?.file} · {pair?.peer.name} vs this student
            </DialogTitle>
            <DialogDescription>Matching lines are highlighted (whitespace ignored). High similarity — review; it is not a verdict.</DialogDescription>
          </DialogHeader>
          {loaded ? <Diff loaded={loaded} peerName={pair?.peer.name ?? ""} /> : <p className="text-[0.8125rem] text-ink-3">Opening both files…</p>}
        </DialogContent>
      </Dialog>
    </section>
  );
}
