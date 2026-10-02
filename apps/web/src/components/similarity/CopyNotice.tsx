"use client";

import { ChevronDown, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { percent } from "./peer-colors";
import { type CopyPeer, strongestPeers } from "./types";

/**
 * Top of a file that matches other students: "Possible copying: this file matches N students (Student 07 · 82 %, …)"
 * with Compare all / Compare with…. Neutral wording — the checker never decides anything.
 */
export function CopyNotice({ peers, onCompare }: { peers: CopyPeer[]; onCompare: (peers: number[]) => void }) {
  const ordered = strongestPeers(peers, peers.length);
  if (ordered.length === 0) return null;
  const n = ordered.length;
  return (
    <div
      role="note"
      data-testid="copy-notice"
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-warn/30 bg-warn-bg px-4 py-2 text-[0.8125rem] text-warn"
    >
      <Copy className="size-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">
        <strong className="font-semibold">Possible copying:</strong> this file matches{" "}
        <strong className="font-semibold">
          {n} student{n === 1 ? "" : "s"}
        </strong>{" "}
        <span data-testid="copy-notice-peers">({ordered.map((p) => `${p.name} · ${percent(p.score)}`).join(", ")})</span>
      </p>
      <span className="flex items-center gap-1.5">
        <Button size="xs" variant="outline" onClick={() => onCompare(strongestPeers(ordered).map((p) => p.studentId))} data-testid="copy-compare-all">
          Compare all
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="xs" variant="outline" data-testid="copy-compare-with">
              Compare with… <ChevronDown aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {ordered.map((p) => (
              <DropdownMenuItem key={p.studentId} onSelect={() => onCompare([p.studentId])} data-testid="copy-compare-with-item">
                <span className="flex-1">{p.name}</span>
                <span className="font-mono text-xs text-ink-3">{percent(p.score)}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </div>
  );
}
