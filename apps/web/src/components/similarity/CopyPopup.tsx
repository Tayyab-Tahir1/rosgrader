"use client";

import { Copy } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** Remembers, per browser session and student, which results the pop-up already announced (new results show it again). */
const key = (base: string) => `copy-popup:${base}`;

function seen(base: string, signature: string): boolean {
  try {
    return window.sessionStorage.getItem(key(base)) === signature;
  } catch {
    return false;
  }
}

function remember(base: string, signature: string) {
  try {
    window.sessionStorage.setItem(key(base), signature);
  } catch {
    // storage blocked: the pop-up may show again, which is harmless
  }
}

/**
 * First time a student is opened in this session: "Possible copying with N students in K files". Dismissible; shown
 * again when the analysis result changes (`signature`).
 */
export function CopyPopup({
  base,
  signature,
  students,
  files,
  onShowFirst,
  onCompareAll,
}: {
  base: string;
  signature: string;
  students: number;
  files: number;
  onShowFirst: () => void;
  onCompareAll: () => void;
}) {
  // the server snapshot says "already seen", so nothing renders before the browser has looked at its session storage
  const announced = useSyncExternalStore(
    () => () => {},
    () => seen(base, signature),
    () => true,
  );
  const [dismissed, setDismissed] = useState<string | null>(null);
  const open = students > 0 && !announced && dismissed !== `${base}|${signature}`;
  const close = (next: boolean) => {
    if (next) return;
    setDismissed(`${base}|${signature}`);
    remember(base, signature);
  };
  const act = (action: () => void) => () => {
    close(false);
    action();
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-md" data-testid="copy-popup">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Copy className="size-4 text-warn" aria-hidden /> Possible copying
          </DialogTitle>
          <DialogDescription>
            Possible copying with {students} student{students === 1 ? "" : "s"} in {files} file{files === 1 ? "" : "s"}. The checker only points at matching code — it never changes a grade; you decide.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>
            Dismiss
          </Button>
          <Button variant="outline" onClick={act(onShowFirst)} data-testid="copy-popup-first">
            Show first match
          </Button>
          <Button onClick={act(onCompareAll)} data-testid="copy-popup-compare">
            Compare all
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
