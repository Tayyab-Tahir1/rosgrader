/** The body was larger than the route accepts. */
export class BodyTooLarge extends Error {}

/**
 * A multipart form read with a byte cap whatever the headers say: a chunked request has no content-length, and
 * `request.formData()` would buffer all of it. Throws BodyTooLarge past `maxBytes`, TypeError for a missing body.
 */
export async function readCappedForm(request: Request, maxBytes: number): Promise<FormData> {
  const reader = request.body?.getReader();
  if (!reader) throw new TypeError("no body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new BodyTooLarge();
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    body.set(c, at);
    at += c.byteLength;
  }
  return new Response(body, { headers: { "content-type": request.headers.get("content-type") ?? "" } }).formData();
}
