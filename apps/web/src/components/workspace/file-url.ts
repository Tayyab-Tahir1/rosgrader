/**
 * A submission file's URL on the review's file route. `v` (the submission version) lets the browser keep it;
 * `w` asks for a smaller image preview (one of the route's PREVIEW_WIDTHS).
 */
export function fileUrl(base: string, path: string, opts: { v?: string | null; w?: 1200 | 1600 } = {}): string {
  const q = new URLSearchParams({ path });
  if (opts.v) q.set("v", opts.v);
  if (opts.w) q.set("w", String(opts.w));
  return `${base}/file?${q.toString()}`;
}

/** A submission video on the review's video route (S47): the original or its playable MP4 copy (POST: that copy's state). */
export function videoUrl(base: string, path: string, opts: { v?: string | null; as?: "original" | "play" } = {}): string {
  const q = new URLSearchParams({ path });
  if (opts.v) q.set("v", opts.v);
  if (opts.as && opts.as !== "original") q.set("as", opts.as);
  return `${base}/video?${q.toString()}`;
}
