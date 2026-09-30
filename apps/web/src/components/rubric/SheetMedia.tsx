"use client";

import { ImageOff, ZoomIn } from "lucide-react";
import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { Media } from "@/lib/rubrics/model";
import { cn } from "@/lib/utils";

export type MediaUrl = (mediaId: string) => string;

export const defaultMediaUrl: MediaUrl = (id) => `/api/media/${id}`;

/** One image (click to zoom) or video (native controls, metadata preload) at its position in the sheet. */
export function MediaFigure({ media, mediaUrl = defaultMediaUrl, compact = false }: { media: Media; mediaUrl?: MediaUrl; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const caption = media.caption?.trim();
  if (!media.mediaId) {
    return (
      <figure className="grid gap-1" data-testid="media-missing">
        <div className="flex h-24 items-center justify-center gap-2 rounded-[var(--panel-radius)] border border-dashed border-rule-strong bg-sunken px-3 text-center text-xs text-ink-2">
          <ImageOff className="size-4 shrink-0" aria-hidden />
          <span>
            {media.kind === "video" ? "Video" : "Image"} missing — “{media.alt || "untitled"}”. Import it again or upload it in the builder.
          </span>
        </div>
      </figure>
    );
  }
  const src = mediaUrl(media.mediaId);
  if (media.kind === "video") {
    return (
      <figure className="grid gap-1">
        <video
          controls
          preload="metadata"
          src={src}
          aria-label={media.alt}
          className={cn("w-full rounded-[var(--panel-radius)] border border-rule bg-sunken", compact ? "max-h-48" : "max-h-80")}
          data-testid="sheet-video"
        />
        {caption && <figcaption className="text-xs text-ink-2">{caption}</figcaption>}
      </figure>
    );
  }
  return (
    <figure className="grid gap-1">
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="group relative block w-fit max-w-full overflow-hidden rounded-[var(--panel-radius)] border border-rule bg-sunken text-left"
        aria-label={`Zoom image: ${media.alt}`}
      >
        {/* Authenticated same-origin media: next/image's optimiser would need the session cookie. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={media.alt} loading="lazy" className={cn("block h-auto max-w-full object-contain", compact ? "max-h-40" : "max-h-72")} data-testid="sheet-image" />
        <span className="absolute right-1.5 bottom-1.5 inline-flex items-center gap-1 rounded-[var(--p-radius-1)] bg-raised/90 px-1.5 py-0.5 text-[0.6875rem] text-ink-2 opacity-90 group-hover:text-ink">
          <ZoomIn className="size-3.5" aria-hidden /> Zoom
        </span>
      </button>
      {caption && <figcaption className="text-xs text-ink-2">{caption}</figcaption>}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[92vh] max-w-[min(94vw,1200px)] grid-rows-[auto_1fr] p-3 sm:p-4">
          <div className="pr-8">
            <DialogTitle className="text-sm">{caption || "Reference image"}</DialogTitle>
            <DialogDescription className="text-xs">{media.alt}</DialogDescription>
          </div>
          <div className="min-h-0 overflow-auto">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt={media.alt} className="mx-auto block h-auto max-h-[80vh] max-w-full object-contain" />
          </div>
        </DialogContent>
      </Dialog>
    </figure>
  );
}

export function MediaList({ media, mediaUrl, compact }: { media?: Media[]; mediaUrl?: MediaUrl; compact?: boolean }) {
  if (!media?.length) return null;
  return (
    <div className="grid gap-2">
      {media.map((m) => (
        <MediaFigure key={m.id} media={m} mediaUrl={mediaUrl} compact={compact} />
      ))}
    </div>
  );
}
