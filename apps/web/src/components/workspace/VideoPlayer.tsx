"use client";

import { Download, FileVideo, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { videoMime } from "@/lib/media/video-types";
import { cn } from "@/lib/utils";
import { videoUrl } from "./file-url";

/** How often the player asks again while the server converts. */
const POLL_MS = 3000;

const NO_CONVERTER = "This browser can't play this video, and the server has no video converter (an admin can install ffmpeg). Download it to watch.";
const COPY_FAILED = "The converted copy could not be played in this browser — download the original to watch.";

type Stage = { at: "original" } | { at: "checking" } | { at: "converting" } | { at: "play" } | { at: "unplayable"; message: string };

const noopSubscribe = () => () => {};

/** Whether this browser claims it can play the type ("" = no); null while server rendering and hydrating. */
function useCanPlay(mime: string): string | null {
  return useSyncExternalStore(
    noopSubscribe,
    () => document.createElement("video").canPlayType(mime),
    () => null,
  );
}

function sizeLabel(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * One submission video (S47). The student's own file plays first when the browser says it can; when it can't (or
 * fails to decode) the player asks the server for a playable MP4 copy and waits while it is made. Without a converter,
 * or when nothing plays, it says so and offers the download. Seeking works: the route answers byte ranges.
 */
export function VideoPlayer({ base, path, version, size, selected = false }: { base: string; path: string; version: string | null; size: number; selected?: boolean }) {
  const can = useCanPlay(videoMime(path));
  const [stage, setStage] = useState<Stage | null>(null);
  // the original was tried (and failed): a missing converter then means nothing plays here
  const triedOriginal = useRef(false);
  const current: Stage | null = stage ?? (can === null ? null : can ? { at: "original" } : { at: "checking" });
  const original = videoUrl(base, path, { v: version });

  const waiting = current?.at === "checking" || current?.at === "converting";
  useEffect(() => {
    if (!waiting) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ask = () => {
      // POST: asking may start the conversion on the server
      fetch(videoUrl(base, path, { v: version }), { method: "POST" })
        .then(async (r) => {
          const body = (await r.json().catch(() => ({}))) as { state?: string; message?: string; error?: string };
          if (cancelled) return;
          if (!r.ok) return setStage({ at: "unplayable", message: body.error ?? "Could not open this video — download it to watch." });
          if (body.state === "ready") return setStage({ at: "play" });
          if (body.state === "converting") {
            setStage({ at: "converting" });
            timer = setTimeout(ask, POLL_MS);
            return;
          }
          // no copy (no converter, or it failed for good): the browser may still manage the original
          if (!triedOriginal.current) {
            triedOriginal.current = true;
            return setStage({ at: "original" });
          }
          setStage({ at: "unplayable", message: body.state === "failed" ? (body.message ?? COPY_FAILED) : NO_CONVERTER });
        })
        .catch(() => !cancelled && setStage({ at: "unplayable", message: "Could not reach the server — download the video to watch." }));
    };
    ask();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [waiting, base, path, version]);

  const src = current?.at === "original" ? original : current?.at === "play" ? videoUrl(base, path, { v: version, as: "play" }) : null;
  const onError = () => {
    if (current?.at === "original") {
      triedOriginal.current = true;
      setStage({ at: "checking" });
    } else if (current?.at === "play") setStage({ at: "unplayable", message: COPY_FAILED });
  };

  return (
    <figure className={cn("min-w-0 border", selected ? "border-accent" : "border-rule")} data-testid="media-video" data-path={path} data-stage={current?.at ?? "pending"}>
      {src ? (
        <video key={src} src={src} controls preload="metadata" playsInline onError={onError} className="block max-h-[70vh] w-full bg-black" aria-label={`Video ${path}`} data-testid="video-player" />
      ) : (
        <div
          className={cn("flex flex-col items-center justify-center gap-2 bg-sunken px-6 text-center text-xs text-ink-2", current?.at === "unplayable" ? "py-8" : "aspect-video max-h-[50vh]")}
          role="status"
        >
          {current?.at === "unplayable" ? (
            <>
              <FileVideo className="size-6 text-ink-3" aria-hidden />
              <p className="max-w-sm" data-testid="video-unplayable">
                {current.message}
              </p>
            </>
          ) : (
            <>
              <LoaderCircle className="size-5 text-ink-3 motion-safe:animate-spin" aria-hidden />
              <p className="max-w-sm">
                {current?.at === "converting" ? "Preparing a playable copy — a long recording takes a few minutes. You can keep grading meanwhile." : "Opening the video…"}
              </p>
            </>
          )}
        </div>
      )}
      <figcaption className="flex items-center gap-2 border-t border-rule px-2 py-1 text-xs text-ink-2">
        <FileVideo className="size-3.5 shrink-0 text-ink-3" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-mono" title={path}>
          {path}
        </span>
        <span className="shrink-0 font-mono text-ink-3 tabular-nums">{sizeLabel(size)}</span>
        <a href={original} download className="inline-flex shrink-0 items-center gap-1 text-accent hover:underline" aria-label={`Download ${path}`}>
          <Download className="size-3.5" aria-hidden /> Download
        </a>
      </figcaption>
    </figure>
  );
}
