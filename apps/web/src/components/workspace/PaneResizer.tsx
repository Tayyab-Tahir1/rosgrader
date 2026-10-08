"use client";

import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import { cn } from "@/lib/utils";
import { PANE_LIMITS } from "./panes";

const KEY_STEP = 16;

/**
 * A draggable divider between two workspace panes (S36), like VS Code's: drag it, or focus it and use ← / →
 * (Shift for bigger steps); a double-click puts the pane back to its default width. `edge` says which side the
 * resized pane is on: "start" for the file list (dragging right widens it), "end" for the sheet.
 */
export function PaneResizer({
  pane,
  edge,
  label,
  width,
  measure,
  onResize,
  onCommit,
  onReset,
  className,
}: {
  pane: "files" | "sheet";
  edge: "start" | "end";
  label: string;
  /** The pane's current width in px, when known. */
  width: number | null;
  /** The pane's rendered width now (the starting point of a drag). */
  measure: () => number;
  /** `done` is true for a key press (a finished change); a drag ends with `onCommit`. */
  onResize: (px: number, done: boolean) => void;
  /** Called when a drag ends, to save the width. */
  onCommit: () => void;
  onReset: () => void;
  className?: string;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const sign = edge === "start" ? 1 : -1;

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button > 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, width: measure() };
    document.documentElement.dataset.resizing = "true";
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    onResize(drag.current.width + sign * (e.clientX - drag.current.x), false);
  };
  const end = () => {
    if (!drag.current) return;
    drag.current = null;
    delete document.documentElement.dataset.resizing;
    onCommit();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? KEY_STEP * 4 : KEY_STEP;
    const now = width ?? measure();
    if (e.key === "ArrowRight") onResize(now + sign * step, true);
    else if (e.key === "ArrowLeft") onResize(now - sign * step, true);
    else if (e.key === "Home") onResize(PANE_LIMITS[pane].min, true);
    else if (e.key === "End") onResize(PANE_LIMITS[pane].max, true);
    else return;
    e.preventDefault();
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={PANE_LIMITS[pane].min}
      aria-valuemax={PANE_LIMITS[pane].max}
      aria-valuenow={width ?? undefined}
      tabIndex={0}
      title={`${label} — drag, or double-click to reset`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      data-testid={`resize-${pane}`}
      className={cn(
        "group relative z-20 -mx-[3px] w-[7px] cursor-col-resize touch-none outline-none",
        "after:absolute after:inset-y-0 after:left-[3px] after:w-px after:transition-colors after:duration-150",
        "hover:after:bg-accent focus-visible:after:w-[3px] focus-visible:after:left-[2px] focus-visible:after:bg-focus active:after:bg-accent",
        className,
      )}
    />
  );
}
