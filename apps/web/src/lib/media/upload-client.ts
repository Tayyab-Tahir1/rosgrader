"use client";

import type { UploadedMedia } from "./http";

/** Must match CHUNK_BYTES in store.ts (kept below the proxy's 10 MB body buffer). */
export const CLIENT_CHUNK_BYTES = 4 * 1024 * 1024;
export const CLIENT_MAX_BYTES = 50 * 1024 * 1024;

export class UploadError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "UploadError";
  }
}

function uploadId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function sendChunk(url: string, body: Blob, headers: Record<string, string>, onProgress: (sent: number) => void): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(xhr.responseText);
      } catch {
        // non-JSON error page
      }
      resolve({ status: xhr.status, body: parsed });
    };
    xhr.onerror = () => reject(new UploadError(0, "Network error while uploading"));
    xhr.send(body);
  });
}

/**
 * Upload a file to /api/media in 4 MB chunks (sequential, in order), reporting overall progress 0–1.
 * The server sniffs the real type; the browser's idea of the type is only used for a quick pre-check.
 */
export async function uploadMedia(file: File, onProgress: (fraction: number) => void = () => {}, url = "/api/media"): Promise<UploadedMedia> {
  if (file.size === 0) throw new UploadError(400, "The file is empty.");
  if (file.size > CLIENT_MAX_BYTES) throw new UploadError(413, "Files can be at most 50 MB.");
  const id = uploadId();
  const count = Math.ceil(file.size / CLIENT_CHUNK_BYTES);
  for (let index = 0; index < count; index++) {
    const start = index * CLIENT_CHUNK_BYTES;
    const chunk = file.slice(start, Math.min(file.size, start + CLIENT_CHUNK_BYTES));
    const res = await sendChunk(
      url,
      chunk,
      {
        "content-type": "application/octet-stream",
        "x-upload-id": id,
        "x-chunk-index": String(index),
        "x-chunk-count": String(count),
        "x-upload-length": String(file.size),
        "x-file-name": encodeURIComponent(file.name),
      },
      (sent) => onProgress(Math.min(1, (start + sent) / file.size)),
    );
    const error = (res.body as { error?: string } | null)?.error;
    if (res.status >= 400) throw new UploadError(res.status, error ?? `Upload failed (HTTP ${res.status})`);
    if (index === count - 1) {
      onProgress(1);
      return res.body as UploadedMedia;
    }
  }
  throw new UploadError(500, "Upload ended without a result");
}
