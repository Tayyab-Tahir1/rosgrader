import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessDeniedError, type Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, media, type User } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { parseRange, serveMedia, uploadMedia } from "./http";
import { IMAGE_MAX_BYTES, inspectMedia, VIDEO_MAX_BYTES } from "./inspect";
import { imageSize, videoDuration } from "./probe";
import { sniff } from "./sniff";
import { CHUNK_BYTES, MediaRejectedError, saveMedia } from "./store";
import { gif, html, jpeg, mp4, padTo, png, svg, webm, webpVp8x } from "./test-files";

describe("sniff", () => {
  it.each([
    ["png", png(), "image/png"],
    ["jpeg", jpeg(), "image/jpeg"],
    ["gif", gif(), "image/gif"],
    ["webp", webpVp8x(), "image/webp"],
    ["mp4", mp4(), "video/mp4"],
    ["webm", webm(), "video/webm"],
  ])("recognises %s from magic bytes", (_name, bytes, mime) => {
    expect(sniff(bytes)?.mime).toBe(mime);
  });

  it.each([
    ["svg", svg()],
    ["html", html()],
    ["quicktime", mp4(5, "qt  ")],
    ["heic", mp4(5, "heic")],
    ["matroska", webm({ docType: "matroska" })],
    ["pdf", new TextEncoder().encode("%PDF-1.7\n")],
    ["empty", new Uint8Array()],
  ])("rejects %s", (_name, bytes) => {
    expect(sniff(bytes)).toBeNull();
  });

  it("ignores a spoofed extension: HTML named photo.png is still HTML", () => {
    const r = inspectMedia(html());
    expect(r).toMatchObject({ ok: false, reason: "unsupported_type" });
  });
});

describe("probe", () => {
  it("reads image dimensions from png, jpeg, gif and webp headers", () => {
    expect(imageSize(png(640, 360), sniff(png())!)).toEqual({ width: 640, height: 360 });
    expect(imageSize(jpeg(800, 600), sniff(jpeg())!)).toEqual({ width: 800, height: 600 });
    expect(imageSize(gif(10, 20), sniff(gif())!)).toEqual({ width: 10, height: 20 });
    expect(imageSize(webpVp8x(300, 200), sniff(webpVp8x())!)).toEqual({ width: 300, height: 200 });
  });

  it("reads mp4 duration from moov/mvhd, even when moov comes after mdat", () => {
    expect(videoDuration(mp4(7.5, "isom", 100), sniff(mp4())!)).toBe(7.5);
  });

  it("reads webm duration from Segment/Info and reports null when absent", () => {
    expect(videoDuration(webm({ seconds: 2 }), sniff(webm())!)).toBeCloseTo(2);
    expect(videoDuration(webm({ seconds: null }), sniff(webm())!)).toBeNull();
  });
});

describe("hostile headers", () => {
  it("treats a huge DocType as not-WebM instead of crashing", () => {
    const b = webm();
    // Rewrite the DocType size (8-byte vint after id 0x4282) to 8 MB.
    const at = b.findIndex((v, i) => v === 0x42 && b[i + 1] === 0x82);
    b.set([0x01, 0, 0, 0, 0, 0x80, 0, 0], at + 2);
    expect(() => sniff(b)).not.toThrow();
    expect(sniff(b)).toBeNull();
  });

  it("reads an 'unknown' mp4 v1 duration and a non-positive webm duration as unknown", () => {
    const v1 = mp4(5);
    const mvhd = v1.findIndex((v, i) => String.fromCharCode(...v1.subarray(i, i + 4)) === "mvhd");
    v1[mvhd + 4] = 1; // version 1: creation(8) modification(8) timescale(4) duration(8)
    v1.set([0, 0, 0x03, 0xe8], mvhd + 4 + 20);
    v1.set([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], mvhd + 4 + 24);
    expect(videoDuration(v1, sniff(v1)!)).toBeNull();
    expect(inspectMedia(v1)).toMatchObject({ ok: true, media: { durationUnknown: true } });
    expect(videoDuration(webm({ seconds: -5 }), sniff(webm())!)).toBeNull();
  });
});

describe("limits", () => {
  it("accepts images up to 10 MB and refuses bigger ones", () => {
    expect(inspectMedia(padTo(png(), IMAGE_MAX_BYTES)).ok).toBe(true);
    expect(inspectMedia(padTo(png(), IMAGE_MAX_BYTES + 1))).toMatchObject({ ok: false, reason: "too_large" });
  });

  it("refuses videos over 50 MB or longer than 120 s", () => {
    expect(inspectMedia(padTo(webm({ seconds: 3 }), VIDEO_MAX_BYTES + 1))).toMatchObject({ ok: false, reason: "too_large" });
    expect(inspectMedia(mp4(121))).toMatchObject({ ok: false, reason: "too_long" });
    expect(inspectMedia(mp4(120)).ok).toBe(true);
  });

  it("accepts a video of unknown duration within the size limit, flagged", () => {
    const r = inspectMedia(webm({ seconds: null }));
    expect(r).toMatchObject({ ok: true, media: { durationUnknown: true, durationSec: null } });
  });
});

describe("parseRange", () => {
  it.each([
    ["bytes=0-3", 10, { start: 0, end: 3 }],
    ["bytes=4-", 10, { start: 4, end: 9 }],
    ["bytes=-3", 10, { start: 7, end: 9 }],
    ["bytes=5-100", 10, { start: 5, end: 9 }],
    ["bytes=10-", 10, "unsatisfiable"],
    ["bytes=-0", 10, "unsatisfiable"],
    ["bytes=0-1,4-5", 10, null],
    ["items=0-1", 10, null],
    [null, 10, null],
  ])("%s of %d", (header, size, expected) => {
    expect(parseRange(header, size)).toEqual(expected);
  });
});

describe("storage and serving", () => {
  // staged upload parts carry the file system's real mtime, which the purge compares with `Date.now()`: under the
  // shifted clock of `npm run test:clock` they would look hours old, so this suite keeps the real clock
  beforeEach(() => {
    vi.useRealTimers();
  });

  let db: Db;
  let dir: string;
  let admin: User;
  let grader: User;
  let actor: Actor;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    dir = mkdtempSync(path.join(tmpdir(), "rosgrader-media-"));
    admin = insertUser(db, "admin");
    grader = insertUser(db, "grader");
    actor = { id: admin.id, role: "admin" };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const ctx = (user: User | null) => ({ user, db, dir });
  const get = (id: string, headers: Record<string, string> = {}) => new Request(`http://localhost/api/media/${id}`, { headers });

  it("stores by content hash with the sniffed extension and audits", () => {
    const bytes = png();
    const { row, deduped } = saveMedia(db, actor, { bytes, originalName: "diagram.png" }, { dir });
    const sha = createHash("sha256").update(bytes).digest("hex");
    expect(row).toMatchObject({ id: sha, kind: "image", mime: "image/png", width: 640, height: 360, originalName: "diagram.png" });
    expect(deduped).toBe(false);
    expect(existsSync(path.join(dir, `${sha}.png`))).toBe(true);
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("media.upload");
  });

  it("deduplicates identical uploads", () => {
    saveMedia(db, actor, { bytes: gif(), originalName: "a.gif" }, { dir });
    const second = saveMedia(db, actor, { bytes: gif(), originalName: "b.gif" }, { dir });
    expect(second.deduped).toBe(true);
    expect(db.select().from(media).all()).toHaveLength(1);
    expect(readdirSync(dir).filter((f) => f.endsWith(".gif"))).toHaveLength(1);
  });

  it("stores a spoofed extension under its real type, and refuses SVG named .png", () => {
    const { row } = saveMedia(db, actor, { bytes: jpeg(), originalName: "photo.png" }, { dir });
    expect(row.mime).toBe("image/jpeg");
    expect(existsSync(path.join(dir, `${row.id}.jpg`))).toBe(true);
    expect(() => saveMedia(db, actor, { bytes: svg(), originalName: "logo.png" }, { dir })).toThrow(MediaRejectedError);
  });

  it("only admins can store media", () => {
    expect(() => saveMedia(db, { id: grader.id, role: "grader" }, { bytes: png(), originalName: "x.png" }, { dir })).toThrow(AccessDeniedError);
  });

  it("serves only to signed-in users with safe headers", async () => {
    const { row } = saveMedia(db, actor, { bytes: png(), originalName: "x.png" }, { dir });
    expect(serveMedia(get(row.id), row.id, ctx(null)).status).toBe(401);
    expect(serveMedia(get(row.id), row.id, ctx({ ...grader, active: false })).status).toBe(401);
    const res = serveMedia(get(row.id), row.id, ctx(grader));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(res.headers.get("etag")).toBe(`"${row.id}"`);
    expect(res.headers.get("cache-control")).toContain("max-age=31536000");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png());
  });

  it("answers byte ranges for video and 304 for a matching ETag", async () => {
    const bytes = webm({ seconds: 2, pad: 100 });
    const { row } = saveMedia(db, actor, { bytes, originalName: "clip.webm" }, { dir });
    const partial = serveMedia(get(row.id, { range: "bytes=0-9" }), row.id, ctx(grader));
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe(`bytes 0-9/${bytes.length}`);
    expect(partial.headers.get("content-length")).toBe("10");
    expect(new Uint8Array(await partial.arrayBuffer())).toEqual(bytes.subarray(0, 10));
    expect(serveMedia(get(row.id, { range: `bytes=${bytes.length}-` }), row.id, ctx(grader)).status).toBe(416);
    expect(serveMedia(get(row.id, { "if-none-match": `"${row.id}"` }), row.id, ctx(grader)).status).toBe(304);
    expect(serveMedia(get(row.id, { range: "bytes=0-9", "if-range": '"stale"' }), row.id, ctx(grader)).status).toBe(200);
  });

  it.each(["../../etc/passwd", "..%2F..%2Fetc%2Fpasswd", "A".repeat(64), `${"a".repeat(64)}.png`, "a".repeat(63), ""])(
    "refuses id %j without touching the filesystem",
    (id) => {
      expect(serveMedia(get("x"), id, ctx(grader)).status).toBe(404);
    },
  );

  describe("chunked upload endpoint", () => {
    const upload = (user: User | null, bytes: Uint8Array, opts: { origin?: string; uploadId?: string; name?: string } = {}) => {
      const count = Math.max(1, Math.ceil(bytes.length / CHUNK_BYTES));
      const uploadId = opts.uploadId ?? "u".repeat(20);
      return Array.from({ length: count }, (_, index) =>
        new Request("http://localhost/api/media", {
          method: "POST",
          headers: {
            host: "localhost",
            origin: opts.origin ?? "http://localhost",
            "x-upload-id": uploadId,
            "x-chunk-index": String(index),
            "x-chunk-count": String(count),
            "x-upload-length": String(bytes.length),
            "x-file-name": encodeURIComponent(opts.name ?? "clip.webm"),
          },
          body: bytes.slice(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES),
        }),
      );
    };

    it("assembles a multi-chunk video and stores it once", async () => {
      const bytes = padTo(webm({ seconds: 2 }), CHUNK_BYTES * 2 + 123);
      const reqs = upload(admin, bytes);
      expect(reqs).toHaveLength(3);
      expect((await uploadMedia(reqs[0], ctx(admin))).status).toBe(202);
      expect((await uploadMedia(reqs[1], ctx(admin))).status).toBe(202);
      const done = await uploadMedia(reqs[2], ctx(admin));
      expect(done.status).toBe(201);
      const body = await done.json();
      expect(body).toMatchObject({ kind: "video", mime: "video/webm", bytes: bytes.length, durationMs: 2000, deduped: false });
      const again = upload(admin, bytes, { uploadId: "v".repeat(20) });
      for (const r of again.slice(0, -1)) await uploadMedia(r, ctx(admin));
      expect((await uploadMedia(again[again.length - 1], ctx(admin))).status).toBe(200);
      expect(readdirSync(path.join(dir, ".uploads"))).toEqual([]);
    });

    it("refuses graders, anonymous users and cross-origin posts", async () => {
      expect((await uploadMedia(upload(null, png())[0], ctx(null))).status).toBe(401);
      expect((await uploadMedia(upload(grader, png())[0], ctx(grader))).status).toBe(403);
      expect((await uploadMedia(upload(admin, png(), { origin: "https://evil.example" })[0], ctx(admin))).status).toBe(403);
    });

    it("maps rejected types and sizes to 415 / 413", async () => {
      expect((await uploadMedia(upload(admin, svg(), { name: "logo.png" })[0], ctx(admin))).status).toBe(415);
      const big = upload(admin, padTo(webm(), VIDEO_MAX_BYTES + 1));
      expect((await uploadMedia(big[0], ctx(admin))).status).toBe(413);
      expect((await uploadMedia(upload(admin, mp4(300))[0], ctx(admin))).status).toBe(413);
    });

    it("stops reading a chunk body as soon as it exceeds the chunk size", async () => {
      const [req] = upload(admin, png());
      const big = new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(1024 * 1024));
          c.close();
        },
      });
      const headers = Object.fromEntries(req.headers);
      const oversized = new Request("http://localhost/api/media", { method: "POST", headers, body: big, duplex: "half" } as RequestInit);
      expect((await uploadMedia(oversized, ctx(admin))).status).toBe(413);
    });

    it("fix 6 — caps unfinished uploads per user at 3 and purges parts older than an hour on every call", async () => {
      const bytes = padTo(webm(), CHUNK_BYTES + 10);
      const first = (id: string) => upload(admin, bytes, { uploadId: id.repeat(20) })[0];
      for (const id of ["a", "b", "c"]) expect((await uploadMedia(first(id), ctx(admin))).status).toBe(202);
      const fourth = await uploadMedia(first("d"), ctx(admin));
      expect(fourth.status).toBe(429);
      // Another admin is not affected by this admin's unfinished uploads.
      const other = insertUser(db, "admin");
      expect((await uploadMedia(upload(other, bytes, { uploadId: "e".repeat(20) })[0], ctx(other))).status).toBe(202);
      // Age the three parts past an hour: any upload call (even a later chunk of another upload) purges them.
      const stage = path.join(dir, ".uploads");
      const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
      for (const f of readdirSync(stage)) if (f.startsWith(`${admin.id}-`)) utimesSync(path.join(stage, f), old, old);
      expect((await uploadMedia(upload(other, bytes, { uploadId: "e".repeat(20) })[1], ctx(other))).status).toBe(201);
      expect(readdirSync(stage)).toEqual([]);
      expect((await uploadMedia(first("d"), ctx(admin))).status).toBe(202);
    });

    it("aborts on an out-of-order chunk", async () => {
      const reqs = upload(admin, padTo(webm(), CHUNK_BYTES + 10));
      const res = await uploadMedia(reqs[1], ctx(admin));
      expect(res.status).toBe(400);
    });

    it("rejects inconsistent chunk headers", async () => {
      const [req] = upload(admin, png());
      const bad = new Request(req, { headers: { ...Object.fromEntries(req.headers), "x-chunk-count": "7" } });
      expect((await uploadMedia(bad, ctx(admin))).status).toBe(400);
    });
  });
});
