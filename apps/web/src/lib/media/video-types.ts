/** Submission video types (S47), client-safe: the route's Content-Type and the player's `canPlayType` question. */

const MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  ogv: "video/ogg",
  avi: "video/x-msvideo",
  wmv: "video/x-ms-wmv",
  flv: "video/x-flv",
  mpg: "video/mpeg",
  mpeg: "video/mpeg",
  "3gp": "video/3gpp",
};

/** The file's extension, lower case ("" without one). */
export const videoExt = (name: string): string => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase();

/** The original's Content-Type, from its extension (the browser decides whether it can play it). */
export function videoMime(name: string): string {
  return MIME[videoExt(name)] ?? "application/octet-stream";
}
