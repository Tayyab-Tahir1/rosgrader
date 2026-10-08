"use client";

import { ImageOff } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * A screenshot that holds its place and fades in once decoded (S36): over a slow link a large image used to paint
 * in strips. An image the browser already has shows at once (`complete` when it mounts); a failed one says so.
 */
export function ShotImage({ src, alt, className, eager = false }: { src: string; alt: string; className?: string; eager?: boolean }) {
  // keyed by src, so a reused instance shows the placeholder again for a new image
  const [state, setState] = useState<{ src: string; status: "loaded" | "failed" } | null>(null);
  const status = state?.src === src ? state.status : "loading";
  if (status === "failed") {
    return (
      <span className="flex min-h-24 items-center justify-center gap-2 bg-sunken px-3 text-xs text-ink-3" role="img" aria-label={`${alt} could not be loaded`}>
        <ImageOff className="size-4" aria-hidden /> Could not load this screenshot
      </span>
    );
  }
  return (
    <span className={cn("block bg-sunken", status === "loading" && "min-h-40 motion-safe:animate-pulse")}>
      {/* eslint-disable-next-line @next/next/no-img-element -- same-origin, auth-checked route; not a static asset */}
      <img
        ref={(el) => {
          if (el?.complete && el.naturalWidth > 0 && status === "loading") setState({ src, status: "loaded" });
        }}
        src={src}
        alt={alt}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        onLoad={() => setState({ src, status: "loaded" })}
        onError={() => setState({ src, status: "failed" })}
        className={cn("transition-opacity duration-200 motion-reduce:transition-none", status === "loaded" ? "opacity-100" : "opacity-0", className)}
        data-loaded={status === "loaded" ? "true" : undefined}
      />
    </span>
  );
}
