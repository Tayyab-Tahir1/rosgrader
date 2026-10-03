"use client";

import type { KeyboardEvent } from "react";
import { useState } from "react";
import { MAX_ZOOM, MIN_ZOOM, stepZoom } from "@/lib/db/appearance-values";
import { cn } from "@/lib/utils";
import { changeAppearance, useAppearance } from "./appearance-client";
import { currentAppearance } from "./text-script";

/** Which way a key changes the code zoom: Ctrl/Cmd + `=`/`+` larger, `-` smaller, `0` back to 100 %. */
export function zoomKeyDirection(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">): 1 | -1 | 0 | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  if (e.key === "=" || e.key === "+") return 1;
  if (e.key === "-" || e.key === "_") return -1;
  if (e.key === "0") return 0;
  return null;
}

function zoomTo(dir: 1 | -1 | 0) {
  const z = currentAppearance().codeZoom;
  const next = dir === 0 ? 100 : stepZoom(z, dir);
  return next === z ? null : changeAppearance({ codeZoom: next });
}

/**
 * Put on a code viewer's scroll box: inside it (only), Ctrl/Cmd + `=` / `-` / `0` zoom the code instead of the page.
 * The change applies at once; the save to the account follows in the background.
 */
export function onCodeZoomKey(e: KeyboardEvent<HTMLElement>): void {
  const dir = zoomKeyDirection(e);
  if (dir === null) return;
  e.preventDefault();
  void zoomTo(dir);
}

/** "A− 100 % A+" for a code viewer's toolbar (or floating over the code). */
export function CodeZoomControl({ className }: { className?: string }) {
  const { codeZoom } = useAppearance();
  const [error, setError] = useState<string | null>(null);
  const click = (dir: 1 | -1 | 0) => {
    const saving = zoomTo(dir);
    if (saving) saving.then((r) => setError(r.ok ? null : r.error), () => setError("Couldn't save the zoom; it applies on this device for now."));
  };
  const btn =
    "inline-flex h-6 min-w-6 items-center justify-center rounded-[var(--p-radius-1)] px-1 text-ink-2 outline-none hover:bg-sunken hover:text-ink focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-40";
  return (
    <div role="group" aria-label="Code size" className={cn("inline-flex items-center gap-px rounded-[var(--control-radius)] border border-rule bg-raised/95 p-px font-sans text-xs shadow-sm", className)} data-testid="code-zoom">
      <button type="button" className={btn} onClick={() => click(-1)} disabled={codeZoom <= MIN_ZOOM} aria-label="Smaller code (Ctrl or Cmd + minus)" title="Smaller code (Ctrl/Cmd −)" data-testid="code-zoom-out">
        A<span aria-hidden>−</span>
      </button>
      <button type="button" className={cn(btn, "w-11 tabular-nums")} onClick={() => click(0)} aria-label={`Code size ${codeZoom} %, reset to 100 %`} title="Reset to 100 % (Ctrl/Cmd 0)" data-testid="code-zoom-reset">
        {codeZoom}%
      </button>
      <button type="button" className={cn(btn, "text-sm")} onClick={() => click(1)} disabled={codeZoom >= MAX_ZOOM} aria-label="Larger code (Ctrl or Cmd + plus)" title="Larger code (Ctrl/Cmd +)" data-testid="code-zoom-in">
        A+
      </button>
      {error && (
        <span role="alert" className="sr-only">
          {error}
        </span>
      )}
    </div>
  );
}
