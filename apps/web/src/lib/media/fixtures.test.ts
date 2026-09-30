import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEMO_IMAGE_SHA, DEMO_VIDEO_SHA } from "@/lib/rubrics/demo";
import { inspectMedia } from "./inspect";

const MEDIA = path.resolve(process.cwd(), "../../fixtures/media");
const read = (name: string) => new Uint8Array(readFileSync(path.join(MEDIA, name)));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe("synthetic demo media (fixtures/media)", () => {
  it("the reference drawing is a small PNG the demo rubric points at", () => {
    const bytes = read("wheel-rig-reference.png");
    expect(inspectMedia(bytes)).toMatchObject({ ok: true, media: { type: { mime: "image/png" }, width: 480, height: 270 } });
    expect(sha(bytes)).toBe(DEMO_IMAGE_SHA);
  });

  it("the motion clip is a 2 s WebM whose duration is read from its header", () => {
    const bytes = read("wheel-rig-motion.webm");
    const r = inspectMedia(bytes);
    expect(r).toMatchObject({ ok: true, media: { type: { mime: "video/webm" }, durationUnknown: false } });
    expect(r.ok && r.media.durationSec).toBeCloseTo(2);
    expect(sha(bytes)).toBe(DEMO_VIDEO_SHA);
  });
});
