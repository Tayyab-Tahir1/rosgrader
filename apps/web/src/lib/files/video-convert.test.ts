import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearSubmissionCache, kindOf, locateSubmissionEntry, readSubmissionEntry } from "@/lib/grades/submission-view";
import { videoMime } from "@/lib/media/video-types";
import { sandboxArgv, sandboxWrap } from "./archive-extract";
import { conversionsSettled, convertArgs, ensurePlayable, findMediaTools, inflateToFile, mediaDirFor, parseProbe, playableState, probeArgs, videoOriginal } from "./video-convert";

const MEDIA = path.resolve(__dirname, "../../../../../fixtures/media");
const tools = findMediaTools({ production: false });
const needsFfmpeg = tools ? "" : " — SKIPPED: ffmpeg is not installed here";

let dataDir: string;
let dir: string;
beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), "rg-video-"));
  dir = path.join(dataDir, "submissions", "1", "2", "v1");
  mkdirSync(dir, { recursive: true });
  clearSubmissionCache();
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

function loose(name: string) {
  const p = path.join(dir, name);
  copyFileSync(path.join(MEDIA, name), p);
  return { name, path: p };
}

async function zipped(entries: Record<string, Uint8Array | string>) {
  const z = new JSZip();
  for (const [name, data] of Object.entries(entries)) z.file(name, data);
  const p = path.join(dir, "sub.zip");
  writeFileSync(p, await z.generateAsync({ type: "uint8array" }));
  return { name: "sub.zip", path: p };
}

describe("video entries", () => {
  it("are their own kind (TypeScript stays text) and download from the file route", async () => {
    for (const name of ["rec.mp4", "a/b.MKV", "x.mov", "x.webm", "x.avi", "x.wmv", "x.flv", "x.mpeg", "x.3gp", "x.ogv", "x.m4v"]) expect(kindOf(name)).toBe("video");
    expect(kindOf("src/node.ts")).toBe("text");
    expect(kindOf("shot.png")).toBe("image");
    const source = { files: [loose("clip.mp4")] };
    const read = await readSubmissionEntry(source, "clip.mp4", 1024 * 1024);
    expect(read.kind).toBe("binary");
    expect(read.mime).toBe("application/octet-stream");
  });

  it("have a content type from the extension, octet-stream when unknown", () => {
    expect(videoMime("a.MP4")).toBe("video/mp4");
    expect(videoMime("a.mkv")).toBe("video/x-matroska");
    expect(videoMime("a.mov")).toBe("video/quicktime");
    expect(videoMime("a.xyz")).toBe("application/octet-stream");
  });

  it("a loose video plays from its cached file; one inside the zip is inflated once into .rosgrader/media", async () => {
    const plain = await locateSubmissionEntry({ files: [loose("clip.mp4")] }, "clip.mp4");
    expect(await videoOriginal(plain, dataDir)).toBe(path.join(dir, "clip.mp4"));

    const bytes = readFileSync(path.join(MEDIA, "clip.mp4"));
    const at = await locateSubmissionEntry({ files: [await zipped({ "pkg/media/run.mp4": bytes, "pkg/a.py": "x = 1\n" })] }, "pkg/media/run.mp4");
    const [first, again] = await Promise.all([videoOriginal(at, dataDir), videoOriginal(at, dataDir)]);
    expect(first).toBe(again);
    expect(path.dirname(first)).toBe(path.join(dir, ".rosgrader", "media"));
    expect(readFileSync(first).equals(bytes)).toBe(true);
    // nothing left in the temp dir
    expect(readdirSync(path.join(dataDir, "tmp"))).toEqual([]);
  });

  it("the media dir of a .rar's view zip is the version's own .rosgrader/media", () => {
    expect(mediaDirFor("/d/v1/sub.zip")).toBe("/d/v1/.rosgrader/media");
    expect(mediaDirFor("/d/v1/.rosgrader/sub.rar.view.zip")).toBe("/d/v1/.rosgrader/media");
  });

  it("inflating writes the entry's bytes exactly, and stops at the cap and says so", async () => {
    const bytes = Uint8Array.from({ length: 300 * 1024 }, (_, i) => (i * 31) % 251);
    const at = await locateSubmissionEntry({ files: [await zipped({ "big.mp4": bytes })] }, "big.mp4");
    expect(await inflateToFile(at.entry!, path.join(dataDir, "out.bin"), 1024)).toBe(false);
    expect(await inflateToFile(at.entry!, path.join(dataDir, "ok.bin"), 1024 * 1024)).toBe(true);
    expect(readFileSync(path.join(dataDir, "ok.bin")).equals(Buffer.from(bytes))).toBe(true);
  });
});

describe("the playable copy", () => {
  it("copies 8-bit 4:2:0 H.264 and AAC, re-encodes anything else, reads with the probed demuxer and local files only", () => {
    const h264 = { codec: "h264", pixFmt: "yuv420p" };
    const copy = convertArgs({ container: "matroska", video: h264, audio: "aac" }, "/in/video", "/out/video.mp4");
    expect(copy.join(" ")).toContain("-protocol_whitelist file -f matroska -i /in/video");
    expect(copy.join(" ")).toContain("-c:v copy");
    expect(copy.join(" ")).toContain("-c:a copy");
    expect(copy.slice(-3)).toEqual(["-movflags", "+faststart", "/out/video.mp4"]);
    const hevc = convertArgs({ container: "mov", video: { codec: "hevc", pixFmt: "yuv420p" }, audio: "opus" }, "/in/video", "/o.mp4").join(" ");
    expect(hevc).toContain("-c:v libx264");
    expect(hevc).toContain("-c:a aac");
    // 10-bit H.264 doesn't play in browsers
    expect(convertArgs({ container: "mov", video: { codec: "h264", pixFmt: "yuv420p10le" }, audio: null }, "/in/video", "/o.mp4").join(" ")).toContain("-c:v libx264");
    expect(convertArgs({ container: "avi", video: { codec: "mpeg4", pixFmt: "yuv420p" }, audio: null }, "/in/video", "/o.mp4")).toContain("-an");
    const again = convertArgs({ container: "mov", video: h264, audio: "aac" }, "/in/video", "/o.mp4", true);
    expect(again).not.toContain("copy");
  });

  it("reads ffprobe's container and first video and audio stream; text formats are not containers", () => {
    expect(parseProbe('{"format":{"format_name":"mov,mp4,m4a,3gp,3g2,mj2"},"streams":[{"codec_type":"audio","codec_name":"aac"},{"codec_type":"video","codec_name":"h264","pix_fmt":"yuv420p"}]}')).toEqual({
      container: "mov",
      video: { codec: "h264", pixFmt: "yuv420p" },
      audio: "aac",
    });
    expect(parseProbe('{"format":{"format_name":"hls"},"streams":[{"codec_type":"video","codec_name":"h264"}]}')?.container).toBeNull();
    expect(parseProbe('{"format":{"format_name":"concat"},"streams":[]}')).toEqual({ container: null, video: null, audio: null });
    expect(parseProbe("not json")).toBeNull();
    expect(probeArgs("/in/video")).toEqual(expect.arrayContaining(["-protocol_whitelist", "file"]));
  });

  it("ffmpeg runs in the archive sandbox: input read-only, only /out writable, an empty environment", () => {
    const argv = sandboxWrap({ bwrap: "/usr/bin/bwrap", prlimit: "/usr/bin/prlimit" }, { source: ["/data/v1/clip.avi", "/in/video"], out: "/data/tmp/media-x", fsize: 10, as: 20 }, ["/usr/bin/ffmpeg", "-i", "/in/video"]);
    expect(argv.slice(0, 4)).toEqual(["/usr/bin/prlimit", "--fsize=10", "--as=20", "--"]);
    expect(argv).toContain("--clearenv");
    expect(argv).toContain("--unshare-all");
    const pairs = (flag: string) => argv.flatMap((a, i) => (a === flag ? [`${argv[i + 1]} ${argv[i + 2]}`] : []));
    expect(pairs("--ro-bind")).toContain("/data/v1/clip.avi /in/video");
    expect(pairs("--bind")).toEqual(["/data/tmp/media-x /out"]);
    expect(argv.slice(-3)).toEqual(["/usr/bin/ffmpeg", "-i", "/in/video"]);
    expect(argv.join(" ")).not.toContain("LIBARCHIVE");
    // bsdtar's argv is unchanged by the shared wrapper
    expect(sandboxArgv({ bsdtar: "/usr/bin/bsdtar", bwrap: "/usr/bin/bwrap", prlimit: null }, { source: "/a.rar", args: ["-tf", "@SRC"], fsize: 1 }).join(" ")).toContain("--setenv LIBARCHIVE_PASSPHRASE");
  });

  it("production needs the sandbox; without ffmpeg the copy is unavailable", async () => {
    const all = () => true;
    expect(findMediaTools({ production: true, platform: "linux", exists: (p) => /ffmpeg|ffprobe/.test(p) })).toBeNull();
    expect(findMediaTools({ production: true, platform: "linux", exists: all })).toMatchObject({ bwrap: "/usr/bin/bwrap", prlimit: "/usr/bin/prlimit" });
    expect(findMediaTools({ exists: () => false })).toBeNull();
    const at = await locateSubmissionEntry({ files: [loose("clip.avi")] }, "clip.avi");
    expect(await ensurePlayable(at, { dataDir, tools: null })).toEqual({ state: "unavailable" });
  });

  it(`an AVI is re-encoded and an MKV remuxed into an MP4 copy, once${needsFfmpeg}`, { skip: !tools, timeout: 60_000 }, async () => {
    for (const name of ["clip.avi", "clip.mkv"]) {
      const at = await locateSubmissionEntry({ files: [loose(name)] }, name);
      expect(await ensurePlayable(at, { dataDir, tools })).toEqual({ state: "converting" });
      expect(await ensurePlayable(at, { dataDir, tools })).toEqual({ state: "converting" });
      await conversionsSettled();
      const ready = await playableState(at);
      expect(ready?.state).toBe("ready");
      const file = (ready as { path: string }).path;
      expect(file).toMatch(/\.play\.mp4$/);
      // an ISO-BMFF file: "ftyp" at byte 4
      expect(readFileSync(file).subarray(4, 8).toString("latin1")).toBe("ftyp");
    }
    expect(readdirSync(path.join(dataDir, "tmp"))).toEqual([]);
  });

  it(`two polls at once start one conversion${needsFfmpeg}`, { skip: !tools, timeout: 60_000 }, async () => {
    const at = await locateSubmissionEntry({ files: [loose("clip.mkv")] }, "clip.mkv");
    const both = await Promise.all([ensurePlayable(at, { dataDir, tools }), ensurePlayable(at, { dataDir, tools })]);
    expect(both).toEqual([{ state: "converting" }, { state: "converting" }]);
    await conversionsSettled();
    expect((await playableState(at))?.state).toBe("ready");
  });

  it(`a playlist renamed .mp4 is not read: no copy, and it is remembered${needsFfmpeg}`, { skip: !tools, timeout: 60_000 }, async () => {
    writeFileSync(path.join(dir, "trick.mp4"), "ffconcat version 1.0\nfile '/etc/hosts'\n");
    const at = await locateSubmissionEntry({ files: [{ name: "trick.mp4", path: path.join(dir, "trick.mp4") }] }, "trick.mp4");
    await ensurePlayable(at, { dataDir, tools });
    await conversionsSettled();
    expect((await ensurePlayable(at, { dataDir, tools })).state).toBe("failed");
    expect(readdirSync(path.join(dir, ".rosgrader", "media")).some((f) => f.endsWith(".play.mp4"))).toBe(false);
  });

  it(`a file that is not a video fails for good and is remembered${needsFfmpeg}`, { skip: !tools, timeout: 60_000 }, async () => {
    writeFileSync(path.join(dir, "fake.mp4"), "not a video at all");
    const at = await locateSubmissionEntry({ files: [{ name: "fake.mp4", path: path.join(dir, "fake.mp4") }] }, "fake.mp4");
    await ensurePlayable(at, { dataDir, tools });
    await conversionsSettled();
    const failed = await ensurePlayable(at, { dataDir, tools });
    expect(failed.state).toBe("failed");
    expect(existsSync(path.join(dir, ".rosgrader", "media"))).toBe(true);
    expect(readdirSync(path.join(dir, ".rosgrader", "media")).some((f) => f.endsWith(".failed"))).toBe(true);
  });
});
