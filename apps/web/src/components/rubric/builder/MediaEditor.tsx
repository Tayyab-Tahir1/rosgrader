"use client";

import { Film, ImageOff, ImagePlus, TriangleAlert } from "lucide-react";
import { useId, useRef, useState } from "react";
import { move, newMedia } from "@/lib/rubrics/builder-ops";
import type { Media } from "@/lib/rubrics/model";
import { cn } from "@/lib/utils";
import { defaultMediaUrl, type MediaUrl } from "../SheetMedia";
import { Field, MoveButtons } from "./fields";

export interface UploadResult {
  id: string;
  kind: "image" | "video";
  durationUnknown?: boolean;
}
export type Uploader = (file: File, onProgress: (fraction: number) => void) => Promise<UploadResult>;

export const ACCEPT = "image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm";

/** Attach images/videos to a section or item: upload with progress, alt text, caption, reorder, remove. */
export function MediaEditor({
  media,
  onChange,
  onAdd,
  upload,
  mediaUrl = defaultMediaUrl,
  disabled,
  label,
}: {
  media: Media[];
  onChange: (media: Media[]) => void;
  /** Called after an upload finishes; must append against the latest state, not the render that started it. */
  onAdd: (media: Media) => void;
  upload?: Uploader;
  mediaUrl?: MediaUrl;
  disabled?: boolean;
  label: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const onFile = async (file: File | undefined) => {
    if (!file || !upload) return;
    setError(null);
    setNotice(null);
    setProgress(0);
    try {
      const res = await upload(file, setProgress);
      onAdd(newMedia(res));
      if (res.durationUnknown) setNotice("The video doesn't state its length — it was accepted (≤ 50 MB) and flagged. Keep clips under 2 minutes.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setProgress(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const set = (i: number, patch: Partial<Media>) => onChange(media.map((m, j) => (j === i ? { ...m, ...patch } : m)));

  return (
    <div className="grid gap-2">
      {media.map((m, i) => (
        <div key={m.id} className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-start gap-3 rounded-[var(--panel-radius)] border border-rule bg-sunken/40 p-2" data-testid="media-editor-row">
          <div className="flex size-18 items-center justify-center overflow-hidden rounded-[var(--p-radius-1)] border border-rule bg-surface">
            {!m.mediaId ? (
              <ImageOff className="size-5 text-ink-3" aria-label="Missing" />
            ) : m.kind === "image" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={mediaUrl(m.mediaId)} alt="" className="size-full object-cover" />
            ) : (
              <Film className="size-5 text-ink-2" aria-label="Video" />
            )}
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field
              label={`Alt text (${m.kind})`}
              value={m.alt}
              placeholder="What does it show?"
              onChange={(e) => set(i, { alt: e.target.value })}
              disabled={disabled}
              aria-invalid={m.alt.trim() === ""}
            />
            <Field label="Caption (optional)" value={m.caption ?? ""} onChange={(e) => set(i, { caption: e.target.value || undefined })} disabled={disabled} />
          </div>
          <MoveButtons what={`${m.kind} ${i + 1}`} index={i} count={media.length} disabled={disabled} onMove={(to) => onChange(move(media, i, to))} onRemove={() => onChange(media.filter((_, j) => j !== i))} />
        </div>
      ))}
      {upload && !disabled && (
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={inputRef}
            id={inputId}
            type="file"
            accept={ACCEPT}
            className="sr-only"
            onChange={(e) => onFile(e.target.files?.[0])}
            disabled={progress !== null}
            aria-label={`Upload image or video for ${label}`}
            data-testid="media-upload-input"
          />
          <label
            htmlFor={inputId}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-[var(--control-radius)] border border-dashed border-rule-strong px-2.5 text-[0.8125rem] text-ink-2 hover:border-ink-3 hover:text-ink",
              progress !== null && "pointer-events-none opacity-60",
            )}
          >
            <ImagePlus className="size-4" aria-hidden /> Add image or video
          </label>
          <span className="text-[0.6875rem] text-ink-3">PNG, JPEG, WebP, GIF ≤ 10 MB · MP4, WebM ≤ 50 MB and 2 min</span>
          {progress !== null && (
            <span className="flex min-w-40 items-center gap-2 text-xs text-ink-2" data-testid="upload-progress">
              <span role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} className="h-1.5 w-28 overflow-hidden rounded-full bg-sunken">
                <span className="block h-full bg-accent transition-[width]" style={{ width: `${Math.round(progress * 100)}%` }} />
              </span>
              {Math.round(progress * 100)} %
            </span>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="flex items-center gap-1.5 text-xs text-danger">
          <TriangleAlert className="size-3.5" aria-hidden /> {error}
        </p>
      )}
      {notice && <p className="text-xs text-warn">{notice}</p>}
    </div>
  );
}
