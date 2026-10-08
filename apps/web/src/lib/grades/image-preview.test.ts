import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { isPreviewWidth, previewImage } = await import("./image-preview");

const png = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: { r: 40, g: 120, b: 200 } } }).png({ compressionLevel: 0 }).toBuffer().then((b) => new Uint8Array(b));

describe("previewImage (S36)", () => {
  it("makes a smaller WebP of a wide screenshot, at the asked width", async () => {
    const original = await png(3000, 1800);
    const p = await previewImage("v1\0shot.png", original, "image/png", 1600);
    expect(p.mime).toBe("image/webp");
    expect(p.bytes.byteLength).toBeLessThan(original.byteLength);
    expect((await sharp(p.bytes).metadata()).width).toBe(1600);
  });

  it("serves the same preview again from memory", async () => {
    const original = await png(2400, 1200);
    const a = await previewImage("v1\0again.png", original, "image/png", 1200);
    const b = await previewImage("v1\0again.png", new Uint8Array([1, 2, 3]), "image/png", 1200);
    expect(b).toBe(a);
  });

  it("decodes once when the same preview is asked for at the same time", async () => {
    const original = await png(2600, 1400);
    const [a, b] = await Promise.all([previewImage("v1\0twice.png", original, "image/png", 1600), previewImage("v1\0twice.png", original, "image/png", 1600)]);
    expect(a.mime).toBe("image/webp");
    expect(b).toBe(a);
  });

  it("returns the original for a narrow image, a GIF, or bytes it can't read", async () => {
    const small = await png(800, 600);
    expect(await previewImage("v1\0small.png", small, "image/png", 1600)).toEqual({ bytes: small, mime: "image/png" });
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
    expect(await previewImage("v1\0anim.gif", gif, "image/gif", 1200)).toEqual({ bytes: gif, mime: "image/gif" });
    const junk = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    expect(await previewImage("v1\0broken.png", junk, "image/png", 1200)).toEqual({ bytes: junk, mime: "image/png" });
  });

  it("accepts only the listed widths", () => {
    expect(isPreviewWidth(1200)).toBe(true);
    expect(isPreviewWidth(1600)).toBe(true);
    expect(isPreviewWidth(1599)).toBe(false);
    expect(isPreviewWidth(Number.NaN)).toBe(false);
  });
});
