"use client";

import { Copy, X } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";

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
  if (!open) return null;
  // Not a modal dialog: it must never block the sheet or the file underneath (graders can ignore it).
  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-labelledby="copy-popup-title"
      data-testid="copy-popup"
      onKeyDown={(e) => e.key === "Escape" && close(false)}
      className="fixed bottom-4 left-4 z-40 grid w-[22rem] max-w-[calc(100vw-2rem)] gap-3 rounded-[var(--dialog-radius)] border border-warn/40 bg-raised p-4 text-ink shadow-[0_12px_32px_rgb(0_0_0/0.18)]"
    >
      <button type="button" onClick={() => close(false)} aria-label="Close" className="absolute top-2.5 right-2.5 rounded-[var(--p-radius-1)] p-1 text-ink-3 hover:bg-sunken hover:text-ink">
        <X className="size-4" aria-hidden />
      </button>
      <h2 id="copy-popup-title" className="flex items-center gap-2 pr-6 text-sm font-semibold">
        <Copy className="size-4 text-warn" aria-hidden /> Possible copying
      </h2>
      <p className="text-[0.8125rem] text-ink-2">
        Possible copying with {students} student{students === 1 ? "" : "s"} in {files} file{files === 1 ? "" : "s"}. The checker only points at matching code — it never changes a grade; you decide.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={act(onShowFirst)} data-testid="copy-popup-first">
          Show first match
        </Button>
        <Button size="sm" onClick={act(onCompareAll)} data-testid="copy-popup-compare">
          Compare all
        </Button>
        <Button size="sm" variant="ghost" onClick={() => close(false)}>
          Dismiss
        </Button>
      </div>
    </section>
  );
}
