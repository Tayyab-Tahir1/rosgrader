"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { WsSimilarity } from "@/components/workspace/types";
import { CompareView, type CompareInitial } from "./CompareView";

/** The compare view in a near-full-screen dialog (opened from the notice bar, popovers, pop-up and header chip). */
export function CompareDialog({
  open,
  onOpenChange,
  base,
  candidates,
  initial,
  fullPageHref,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  base: string;
  candidates: WsSimilarity[];
  /** Changes whenever the dialog is opened for a new request (remounts the view). */
  initial: (CompareInitial & { seq: number }) | null;
  fullPageHref?: string;
}) {
  return (
    <Dialog open={open && initial !== null} onOpenChange={onOpenChange}>
      <DialogContent className="top-[3vh] grid h-[94vh] max-w-[96vw] translate-y-0 grid-rows-[auto_minmax(0,1fr)] gap-0 p-0" data-testid="compare-dialog">
        <DialogHeader className="border-b border-rule px-4 py-3">
          <DialogTitle>Compare copies</DialogTitle>
          <DialogDescription>
            Side by side with the students whose code matches. High similarity — review; it is not a verdict.
            {fullPageHref && (
              <>
                {" "}
                <a href={fullPageHref} className="text-accent hover:underline">
                  Open as a full page
                </a>
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {initial && <CompareView key={initial.seq} base={base} candidates={candidates} initial={initial} />}
      </DialogContent>
    </Dialog>
  );
}
