/** A chunked request (no content-length) streaming `mb` MiB of zeros; `pulled()` says how much was read. */
export function chunkedRequest(url: string, mb: number) {
  const chunk = new Uint8Array(1024 * 1024);
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled >= mb) return controller.close();
      pulled += 1;
      controller.enqueue(chunk);
    },
  });
  const request = new Request(url, { method: "POST", body, headers: { "content-type": "multipart/form-data; boundary=x" }, duplex: "half" } as RequestInit);
  return { request, pulled: () => pulled };
}
