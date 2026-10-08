"use client";

import { ChevronLeft, ChevronRight, ExternalLink, Maximize, Minus, Plus } from "lucide-react";
import { type KeyboardEvent, type PointerEvent, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

export interface LightboxImage {
  path: string;
  /** A smaller WebP shown at once. */
  preview: string;
  /** The original, swapped in when it has loaded. */
  full: string;
}

const MIN_SCALE = 1;
const MAX_SCALE = 8;
const STEP = 1.4;

interface View {
  scale: number;
  x: number;
  y: number;
}
const FIT: View = { scale: 1, x: 0, y: 0 };
const clamp = (n: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, n));

/** Zoom to `next` keeping the point `m` (relative to the stage centre) where it is on screen. */
function zoomAt(v: View, next: number, m: { x: number; y: number }): View {
  const scale = clamp(next);
  if (scale === MIN_SCALE) return FIT;
  const k = scale / v.scale;
  return { scale, x: m.x - (m.x - v.x) * k, y: m.y - (m.y - v.y) * k };
}

/**
 * Screenshots full screen (S36): the preview first, then the original; zoom with the wheel or a pinch, the
 * buttons or + / − / 0, drag to pan, double-click to zoom in or back to fit, ← / → for the other screenshots.
 */
export function ImageLightbox({ images, index, onIndex, onClose }: { images: LightboxImage[]; index: number | null; onIndex: (i: number) => void; onClose: () => void }) {
  const image = index === null ? null : (images[index] ?? null);
  return (
    <Dialog open={image !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="top-0 left-0 grid h-dvh w-screen max-w-none translate-x-0 translate-y-0 grid-rows-[auto_minmax(0,1fr)] gap-0 rounded-none border-0 bg-[oklch(14%_0_0)] p-0 text-[oklch(96%_0_0)] [&>button:last-child]:text-[oklch(80%_0_0)] [&>button:last-child]:hover:bg-white/10 [&>button:last-child]:hover:text-white"
        data-testid="image-lightbox"
        aria-describedby="lightbox-help"
        // the stage takes focus itself (and again after each next / previous), so the arrow keys keep working
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {image && index !== null && <Viewer key={image.path} image={image} index={index} count={images.length} onIndex={onIndex} />}
      </DialogContent>
    </Dialog>
  );
}

function Viewer({ image, index, count, onIndex }: { image: LightboxImage; index: number; count: number; onIndex: (i: number) => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const [view, setView] = useState<View>(FIT);
  const [fullLoaded, setFullLoaded] = useState(false);
  const [smooth, setSmooth] = useState(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ view: View; dist: number; mid: { x: number; y: number } } | null>(null);

  // each screenshot remounts the viewer: put focus back on the stage so ← / → keep stepping
  useEffect(() => stage.current?.focus(), []);

  useEffect(() => {
    let live = true;
    const pre = new Image();
    pre.onload = () => live && setFullLoaded(true);
    pre.src = image.full;
    return () => {
      live = false;
    };
  }, [image.full]);

  /** A point in stage-centre coordinates. */
  const local = useCallback((clientX: number, clientY: number) => {
    const r = stage.current?.getBoundingClientRect();
    return r ? { x: clientX - r.left - r.width / 2, y: clientY - r.top - r.height / 2 } : { x: 0, y: 0 };
  }, []);

  const step = (factor: number) => {
    setSmooth(true);
    setView((v) => zoomAt(v, v.scale * factor, { x: 0, y: 0 }));
  };
  const actualSize = () => {
    const el = img.current;
    if (!el || !el.clientWidth) return;
    setSmooth(true);
    setView((v) => zoomAt(v, el.naturalWidth / el.clientWidth, { x: 0, y: 0 }));
  };
  const reset = () => {
    setSmooth(true);
    setView(FIT);
  };
  const go = (delta: number) => {
    const next = index + delta;
    if (next >= 0 && next < count) onIndex(next);
  };

  // a native, non-passive listener: a trackpad pinch (ctrl+wheel) must zoom the screenshot, not the whole page
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: globalThis.WheelEvent) => {
      e.preventDefault();
      setSmooth(false);
      const m = local(e.clientX, e.clientY);
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      setView((v) => zoomAt(v, v.scale * factor, m));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [local]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setSmooth(false);
    const pts = [...pointers.current.values()];
    if (pts.length === 2) {
      const [a, b] = pts;
      gesture.current = { view, dist: Math.hypot(a.x - b.x, a.y - b.y), mid: local((a.x + b.x) / 2, (a.y + b.y) / 2) };
    }
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.current.values()];
    if (pts.length === 2 && gesture.current) {
      const [a, b] = pts;
      const g = gesture.current;
      setView(zoomAt(g.view, g.view.scale * (Math.hypot(a.x - b.x, a.y - b.y) / g.dist), g.mid));
    } else if (pts.length === 1) {
      setView((v) => (v.scale > 1 ? { ...v, x: v.x + e.clientX - prev.x, y: v.y + e.clientY - prev.y } : v));
    }
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) gesture.current = null;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight") go(1);
    else if (e.key === "ArrowLeft") go(-1);
    else if (e.key === "+" || e.key === "=") step(STEP);
    else if (e.key === "-" || e.key === "_") step(1 / STEP);
    else if (e.key === "0") reset();
    else return;
    e.preventDefault();
  };

  const control = "text-[oklch(90%_0_0)] hover:bg-white/10 hover:text-white disabled:opacity-40";
  return (
    <>
      <div className="flex flex-wrap items-center gap-1 border-b border-white/10 py-2 pr-12 pl-3" onKeyDown={onKeyDown}>
        <DialogTitle className="mr-auto min-w-0 truncate font-mono text-xs font-normal">{image.path}</DialogTitle>
        <DialogDescription id="lightbox-help" className="sr-only">
          Scroll or pinch to zoom, drag to move, double-click to zoom in or back to fit; arrow keys show the other screenshots.
        </DialogDescription>
        {count > 1 && (
          <span className="px-1 font-mono text-xs text-[oklch(75%_0_0)] tabular-nums" data-testid="lightbox-position">
            {index + 1} / {count}
          </span>
        )}
        <Button type="button" size="icon-sm" variant="ghost" className={control} onClick={() => go(-1)} disabled={index === 0} aria-label="Previous screenshot">
          <ChevronLeft aria-hidden />
        </Button>
        <Button type="button" size="icon-sm" variant="ghost" className={control} onClick={() => go(1)} disabled={index >= count - 1} aria-label="Next screenshot">
          <ChevronRight aria-hidden />
        </Button>
        <span className="mx-1 h-4 w-px bg-white/15" aria-hidden />
        <Button type="button" size="icon-sm" variant="ghost" className={control} onClick={() => step(1 / STEP)} disabled={view.scale <= MIN_SCALE} aria-label="Zoom out">
          <Minus aria-hidden />
        </Button>
        <Button type="button" size="xs" variant="ghost" className={`${control} min-w-14 font-mono tabular-nums`} onClick={reset} aria-label="Fit to the window" data-testid="lightbox-zoom">
          {Math.round(view.scale * 100)}%
        </Button>
        <Button type="button" size="icon-sm" variant="ghost" className={control} onClick={() => step(STEP)} disabled={view.scale >= MAX_SCALE} aria-label="Zoom in">
          <Plus aria-hidden />
        </Button>
        <Button type="button" size="xs" variant="ghost" className={control} onClick={actualSize} aria-label="Actual size">
          <Maximize aria-hidden /> 1:1
        </Button>
        <a href={image.full} target="_blank" rel="noopener noreferrer" className={`inline-flex h-7 items-center gap-1 rounded-[var(--control-radius)] px-2 text-xs ${control}`}>
          <ExternalLink className="size-3.5" aria-hidden /> Original
        </a>
      </div>
      <div
        ref={stage}
        className={`relative flex min-h-0 touch-none items-center justify-center overflow-hidden select-none ${view.scale > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onLostPointerCapture={onPointerUp}
        onDoubleClick={(e) => {
          setSmooth(true);
          const m = local(e.clientX, e.clientY);
          setView((v) => (v.scale > 1 ? FIT : zoomAt(v, 2.5, m)));
        }}
        onKeyDown={onKeyDown}
        tabIndex={0}
        aria-label="Screenshot — zoom and move"
        data-testid="lightbox-stage"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- same-origin, auth-checked route */}
        <img
          ref={img}
          src={fullLoaded ? image.full : image.preview}
          alt={`Screenshot ${image.path}`}
          draggable={false}
          className={`max-h-full max-w-full object-contain will-change-transform ${smooth ? "motion-safe:transition-transform motion-safe:duration-150" : ""}`}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          data-testid="lightbox-image"
          data-full={fullLoaded ? "true" : undefined}
        />
        {!fullLoaded && <span className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-xs text-[oklch(85%_0_0)]">Loading full resolution…</span>}
      </div>
    </>
  );
}
