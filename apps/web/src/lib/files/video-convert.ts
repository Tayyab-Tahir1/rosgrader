import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type JSZip from "jszip";
import { DomainError } from "@/lib/auth/types";
import { type LocatedEntry, MAX_ARCHIVE_BYTES } from "@/lib/grades/submission-view";
import { videoExt } from "@/lib/media/video-types";
import { VIEW_DIR, sandboxWrap, sweepStaleTmp } from "./archive-extract";

/**
 * Videos in a submission (S47): the Media tab plays them from disk with byte ranges, so a 200 MB screen recording is
 * never held in memory. A video inside the zip is inflated once to `.rosgrader/media/<key>.<ext>` beside the cached
 * files (the daily cleanup removes it with them).
 *
 * Inflating is one entry at a time, at most 200 MB each and MEDIA_VERSION_BYTES per submission version in all.
 *
 * What the browser cannot play (AVI, WMV, FLV, HEVC, MKV in Safari…) gets a playable MP4 copy when ffmpeg is installed:
 * ffprobe reads the container and codecs, 8-bit 4:2:0 H.264 is copied as is (seconds), anything else is re-encoded (one
 * at a time, two threads, niced). ffmpeg parses untrusted input: it runs in the same sandbox as bsdtar (bwrap + prlimit;
 * never unwrapped in production), reads local files only (`-protocol_whitelist file`) and only real video containers
 * (a playlist or concat script renamed `.mp4` is refused). Without ffmpeg those videos keep a Download button.
 */

export interface MediaTools {
  ffmpeg: string;
  ffprobe: string;
  bwrap: string | null;
  prlimit: string | null;
  /** Lowers the conversions' priority on the shared host when present. */
  nice?: string | null;
}

const BIN_DIRS = ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"];
const MEDIA_DIR = "media";
/** Inflated videos and converted copies of one submission version, in all: past it the rest only downloads. */
export const MEDIA_VERSION_BYTES = 1024 * 1024 * 1024;
/** Whatever a converted copy may weigh (a re-encode of a 200 MB recording stays far below). */
const OUTPUT_BYTES = 2 * 1024 * 1024 * 1024;
const ADDRESS_SPACE = 4 * 1024 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 60_000;
const CONVERT_TIMEOUT_MS = 20 * 60_000;
const BACKOFF_MS = 5 * 60_000;
/** Conversions waiting at most: past it a video is "busy, try again later" instead of joining the queue. */
const MAX_WAITING = 8;
const MEDIA_ENV = { LC_ALL: "C.UTF-8", PATH: "/usr/bin:/bin" } as unknown as NodeJS.ProcessEnv;

/**
 * ffprobe's container names this converts (the first of its comma list), each read with its own demuxer only: MP4/MOV,
 * Matroska/WebM, AVI, WMV (asf), FLV, Ogg, MPEG-PS/TS. Text formats (HLS, concat, ffconcat, tty…) never qualify.
 */
const CONTAINERS: ReadonlySet<string> = new Set(["mov", "matroska", "avi", "asf", "flv", "ogg", "mpeg", "mpegts"]);

/** Absolute paths of ffmpeg / ffprobe (and the sandbox); null when they cannot be used. Production requires the sandbox. */
export function findMediaTools(opts: { production?: boolean; platform?: NodeJS.Platform; exists?: (p: string) => boolean } = {}): MediaTools | null {
  const production = opts.production ?? process.env.NODE_ENV === "production";
  const platform = opts.platform ?? process.platform;
  const exists = opts.exists ?? existsSync;
  const which = (name: string) => BIN_DIRS.map((d) => path.join(/*turbopackIgnore: true*/ d, name)).find(exists) ?? null;
  const ffmpeg = which("ffmpeg");
  const ffprobe = which("ffprobe");
  if (!ffmpeg || !ffprobe) return null;
  const bwrap = platform === "linux" ? which("bwrap") : null;
  const prlimit = platform === "linux" ? which("prlimit") : null;
  if (production && (!bwrap || !prlimit)) return null;
  return { ffmpeg, ffprobe, bwrap, prlimit, nice: which("nice") };
}

let toolsCache: { tools: MediaTools | null; at: number } | null = null;
/** findMediaTools for the routes, looked up again after a minute (ffmpeg installed while the server runs counts). */
export function mediaTools(now = Date.now()): MediaTools | null {
  if (!toolsCache || now - toolsCache.at > 60_000) toolsCache = { tools: findMediaTools(), at: now };
  return toolsCache.tools;
}

/** `.rosgrader/media` of the submission version the file belongs to (a .rar's view zip already sits in `.rosgrader`). */
export function mediaDirFor(containerPath: string): string {
  const dir = path.dirname(containerPath);
  return path.join(path.basename(dir) === VIEW_DIR ? path.dirname(dir) : dir, VIEW_DIR, MEDIA_DIR);
}

/** One name per (file, entry) of a version: several cached zips may hold the same inner path. */
const keyOf = (at: LocatedEntry) => createHash("sha256").update(`${at.container.name}\0${at.inner}`).digest("hex").slice(0, 32);

const isFile = async (p: string) => (await lstat(p).catch(() => null))?.isFile() ?? false;

/** `.rosgrader` and its media dir are ours; anything else there (a link, a file) is never worked around. */
async function ownMediaDir(containerPath: string): Promise<string> {
  const dir = mediaDirFor(containerPath);
  for (const d of [path.dirname(dir), dir]) {
    const st = await lstat(d).catch(() => null);
    if (st && !st.isDirectory()) throw new DomainError("entry_not_found", "The video could not be prepared");
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Bytes already in a media dir (regular files only). */
async function mediaBytes(dir: string): Promise<number> {
  let total = 0;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const st = await lstat(path.join(dir, name)).catch(() => null);
    if (st?.isFile()) total += st.size;
  }
  return total;
}

/** A temp dir under DATA_DIR/tmp: the same disk as the submissions, so moving a finished file in is one rename. */
async function tmpDir(dataDir: string): Promise<string> {
  const root = path.join(dataDir, "tmp");
  await mkdir(root, { recursive: true, mode: 0o700 });
  await sweepStaleTmp(root);
  return mkdtemp(path.join(root, "media-"));
}

/** Inflate one zip entry to `file`, never past `cap` bytes (the zip's sizes are the student's to choose). False past the cap. */
export async function inflateToFile(entry: JSZip.JSZipObject, file: string, cap: number): Promise<boolean> {
  const out = await open(file, "wx", 0o600);
  // every write settles before the file is closed, whatever ends the inflate
  let writes: Promise<void> = Promise.resolve();
  try {
    const stream = (entry as unknown as { internalStream(t: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array> }).internalStream("uint8array");
    return await new Promise<boolean>((resolve, reject) => {
      let total = 0;
      let settled = false;
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        stream.pause();
        reject(error);
      };
      const writeAll = async (chunk: Uint8Array) => {
        for (let at = 0; at < chunk.byteLength; ) at += (await out.write(chunk, at, chunk.byteLength - at)).bytesWritten;
      };
      stream
        .on("data", (chunk: Uint8Array) => {
          if (settled) return;
          total += chunk.byteLength;
          if (total > cap) {
            settled = true;
            stream.pause();
            resolve(false);
            return;
          }
          // one write at a time: the inflate waits for the disk
          stream.pause();
          writes = writes.then(() => writeAll(chunk)).then(() => {
            if (!settled) stream.resume();
          }, fail);
        })
        .on("error", () => fail(new DomainError("unreadable_archive", "The archive could not be read (corrupt or not a zip)")))
        .on("end", () => {
          void writes.then(() => {
            if (settled) return;
            settled = true;
            resolve(true);
          }, fail);
        })
        .resume();
    });
  } finally {
    await writes.catch(() => undefined);
    await out.close();
  }
}

const extracting = new Map<string, Promise<string>>();
let extractQueue: Promise<unknown> = Promise.resolve();

/**
 * The original video on disk: a loose cached file as it is, a zip entry inflated once into the media dir (one at a
 * time on the server). Throws entry_too_large past MAX_ARCHIVE_BYTES, media_budget once the version's media dir holds
 * MEDIA_VERSION_BYTES.
 */
export async function videoOriginal(at: LocatedEntry, dataDir: string): Promise<string> {
  if (!at.entry) return at.container.path;
  const entry = at.entry;
  const target = path.join(mediaDirFor(at.container.path), `${keyOf(at)}.${videoExt(at.inner) || "bin"}`);
  if (await isFile(target)) return target;
  const running = extracting.get(target);
  if (running) return running;
  const job = extractQueue
    .then(async () => {
      if (await isFile(target)) return target;
      const dir = await ownMediaDir(at.container.path);
      const room = MEDIA_VERSION_BYTES - (await mediaBytes(dir));
      if (room <= 0) throw budgetSpent();
      const tmp = await tmpDir(dataDir);
      try {
        const part = path.join(tmp, "video");
        if (!(await inflateToFile(entry, part, Math.min(MAX_ARCHIVE_BYTES, room)))) {
          throw room < MAX_ARCHIVE_BYTES ? budgetSpent() : new DomainError("entry_too_large", "The video is too large to play here — download the original instead");
        }
        await rename(part, target);
        return target;
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    })
    .finally(() => extracting.delete(target));
  extractQueue = job.catch(() => undefined);
  extracting.set(target, job);
  return job;
}

const budgetSpent = () => new DomainError("media_budget", "This submission's videos are too large in all to play here — download them instead");

export type Playable = { state: "ready"; path: string } | { state: "converting" } | { state: "failed"; message: string } | { state: "unavailable" };

type FailCode = "no_video" | "not_video" | "too_large" | "too_long" | "unreadable" | "busy" | "not_now";

const FAILURES: Record<FailCode, string> = {
  no_video: "There is no video stream in this file — download it to check what it is.",
  not_video: "This file isn't a video the server converts — download it to check what it is.",
  too_large: "The video is too large to convert here — download it to watch.",
  too_long: "Converting this video took too long — download it to watch.",
  unreadable: "The server could not convert this video — download it to watch.",
  busy: "The server is converting other videos — try again in a few minutes, or download it.",
  not_now: "The video converter isn't working on the server right now — try again later, or download it.",
};

/** Failures that depend only on the file are remembered beside it; the others back off in memory and are tried again. */
const PERSISTENT: ReadonlySet<FailCode> = new Set(["no_video", "not_video", "too_large", "too_long", "unreadable"]);
const backoff = new Map<string, { code: FailCode; until: number }>();
const converting = new Map<string, Promise<void>>();
let queue: Promise<unknown> = Promise.resolve();

const playablePath = (at: LocatedEntry) => path.join(mediaDirFor(at.container.path), `${keyOf(at)}.play.mp4`);
const failedPath = (at: LocatedEntry) => path.join(mediaDirFor(at.container.path), `${keyOf(at)}.failed`);

/** The copy or the remembered failure on disk. */
async function onDisk(at: LocatedEntry): Promise<Playable | null> {
  const ready = playablePath(at);
  if (await isFile(ready)) return { state: "ready", path: ready };
  if (!(await isFile(failedPath(at)))) return null;
  const code = (await readFile(failedPath(at), "utf8").catch(() => "unreadable")).trim() as FailCode;
  return { state: "failed", message: FAILURES[code] ?? FAILURES.unreadable };
}

function heldBack(ready: string, now: number): Playable | null {
  const held = backoff.get(ready);
  if (held && held.until > now) return { state: "failed", message: FAILURES[held.code] };
  if (held) backoff.delete(ready);
  return null;
}

/** What is known about the playable copy, without starting anything. */
export async function playableState(at: LocatedEntry, now = Date.now()): Promise<Playable | null> {
  const known = await onDisk(at);
  if (known) return known;
  const ready = playablePath(at);
  if (converting.has(ready)) return { state: "converting" };
  return heldBack(ready, now);
}

/** The playable MP4 copy: ready, failed, or started now (one conversion at a time, at most MAX_WAITING waiting). */
export async function ensurePlayable(at: LocatedEntry, opts: { dataDir: string; tools: MediaTools | null; now?: number }): Promise<Playable> {
  const known = await playableState(at, opts.now);
  if (known) return known;
  if (!opts.tools) return { state: "unavailable" };
  const ready = playablePath(at);
  // checked and claimed with nothing awaited in between: two polls at once start one conversion
  if (converting.has(ready)) return { state: "converting" };
  if (converting.size >= MAX_WAITING) return { state: "failed", message: FAILURES.busy };
  const tools = opts.tools;
  const job = queue.then(() => convert(at, opts.dataDir, tools)).finally(() => converting.delete(ready));
  converting.set(ready, job);
  queue = job.catch(() => undefined);
  return { state: "converting" };
}

/** Test seam: wait for the conversions started so far. */
export function conversionsSettled(): Promise<unknown> {
  return queue;
}

type RunResult = { ok: true; stdout: string } | { ok: false; reason: "timeout" | "failed" };

function run(tools: MediaTools, argv: string[], io: { source: string; out?: string }, timeoutMs: number): Promise<RunResult> {
  const niced = tools.nice ? [tools.nice, "-n", "10", ...argv] : argv;
  const [cmd, ...args] = sandboxWrap(tools, { source: [io.source, "/in/video"], out: io.out, fsize: OUTPUT_BYTES, as: ADDRESS_SPACE }, niced);
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 1024 * 1024, env: MEDIA_ENV, encoding: "utf8" }, (error, stdout) => {
      if (!error) return resolve({ ok: true, stdout });
      resolve({ ok: false, reason: (error as { killed?: boolean }).killed ? "timeout" : "failed" });
    });
  });
}

/**
 * Whether the sandboxed tools start at all (`ffprobe -version`), once per process while it works: a sandbox that does
 * not start on this host must not be remembered as "this video can't be converted".
 */
let sandboxOk: Promise<boolean> | null = null;
function sandboxStarts(tools: MediaTools): Promise<boolean> {
  sandboxOk ??= run(tools, [tools.ffprobe, "-version"], { source: "/dev/null" }, PROBE_TIMEOUT_MS).then((r) => {
    if (!r.ok) {
      console.error("video conversion: the sandboxed ffprobe did not start", { reason: r.reason });
      sandboxOk = null;
    }
    return r.ok;
  });
  return sandboxOk;
}

export interface Probed {
  /** ffprobe's demuxer for the file (first of its list), null when it isn't one of CONTAINERS. */
  container: string | null;
  video: { codec: string; pixFmt: string | null } | null;
  audio: string | null;
}

/** The container and the first video and audio stream ffprobe reports; null when its output isn't understood. */
export function parseProbe(json: string): Probed | null {
  try {
    const parsed = JSON.parse(json) as { format?: { format_name?: string }; streams?: { codec_type?: string; codec_name?: string; pix_fmt?: string }[] };
    const streams = parsed.streams ?? [];
    const first = (type: string) => streams.find((s) => s.codec_type === type && s.codec_name);
    const name = (parsed.format?.format_name ?? "").split(",")[0];
    const v = first("video");
    return { container: CONTAINERS.has(name) ? name : null, video: v ? { codec: v.codec_name!, pixFmt: v.pix_fmt ?? null } : null, audio: first("audio")?.codec_name ?? null };
  } catch {
    return null;
  }
}

/** ffprobe's arguments: local files only, the container and each stream's codec. */
export function probeArgs(input: string): string[] {
  return ["-v", "error", "-protocol_whitelist", "file", "-show_entries", "format=format_name:stream=codec_type,codec_name,pix_fmt", "-of", "json", input];
}

/**
 * ffmpeg's arguments for a browser-safe MP4, reading `input` with the probed demuxer only. 8-bit 4:2:0 H.264 is copied
 * (10-bit and 4:4:4 don't play in browsers), AAC / MP3 audio too; the rest is re-encoded. `reencode` re-encodes both
 * whatever they are (a copy the MP4 muxer refused).
 */
export function convertArgs(probed: { container: string; video: { codec: string; pixFmt: string | null }; audio: string | null }, input: string, output: string, reencode = false): string[] {
  const copyVideo = !reencode && probed.video.codec === "h264" && (probed.video.pixFmt === "yuv420p" || probed.video.pixFmt === "yuvj420p");
  const copyAudio = !reencode && (probed.audio === "aac" || probed.audio === "mp3");
  const video = copyVideo ? ["-c:v", "copy"] : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p", "-vf", "scale='min(1920,trunc(iw/2)*2)':-2"];
  const audio = probed.audio === null ? ["-an"] : copyAudio ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "128k", "-ac", "2"];
  return [
    ...["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-protocol_whitelist", "file", "-f", probed.container, "-i", input],
    ...["-map", "0:v:0", "-map", "0:a:0?", ...video, ...audio, "-threads", "2", "-movflags", "+faststart", output],
  ];
}

async function convert(at: LocatedEntry, dataDir: string, tools: MediaTools): Promise<void> {
  // queued behind others: another request may have made it meanwhile
  if (await onDisk(at)) return;
  const ready = playablePath(at);
  if (heldBack(ready, Date.now())) return;
  const remember = async (code: FailCode) => {
    const later = () => backoff.set(ready, { code, until: Date.now() + BACKOFF_MS });
    if (!PERSISTENT.has(code)) return void later();
    await writeFile(failedPath(at), code, { mode: 0o600 }).catch(later);
  };
  let tmp: string | null = null;
  try {
    await ownMediaDir(at.container.path);
    let source: string;
    try {
      source = await videoOriginal(at, dataDir);
    } catch (error) {
      const code = error instanceof DomainError ? error.code : null;
      // a full disk or a read error may pass; a file too large (or a version over its budget) won't
      return await remember(code === "entry_too_large" || code === "media_budget" ? "too_large" : code === "unreadable_archive" ? "unreadable" : "not_now");
    }
    if ((await stat(/*turbopackIgnore: true*/ source)).size > MAX_ARCHIVE_BYTES) return await remember("too_large");
    if (!(await sandboxStarts(tools))) return await remember("not_now");
    const wrapped = Boolean(tools.bwrap);
    const input = wrapped ? "/in/video" : source;
    const probe = await run(tools, [tools.ffprobe, ...probeArgs(input)], { source }, PROBE_TIMEOUT_MS);
    if (!probe.ok) return await remember(probe.reason === "timeout" ? "not_now" : "unreadable");
    const probed = parseProbe(probe.stdout);
    if (!probed) return await remember("unreadable");
    if (!probed.container) return await remember("not_video");
    if (!probed.video) return await remember("no_video");
    const plan = { container: probed.container, video: probed.video, audio: probed.audio };
    const room = MEDIA_VERSION_BYTES - (await mediaBytes(mediaDirFor(at.container.path)));
    if (room <= 0) return await remember("too_large");
    tmp = await tmpDir(dataDir);
    const output = wrapped ? "/out/video.mp4" : path.join(tmp, "video.mp4");
    const ffmpeg = (reencode: boolean) => run(tools, [tools.ffmpeg, ...convertArgs(plan, input, output, reencode)], { source, out: tmp! }, CONVERT_TIMEOUT_MS);
    let made = await ffmpeg(false);
    // a stream copy the MP4 muxer refused: re-encode everything once
    if (!made.ok && made.reason === "failed" && convertArgs(plan, input, output).includes("copy")) {
      await rm(path.join(tmp, "video.mp4"), { force: true });
      made = await ffmpeg(true);
    }
    if (!made.ok) return await remember(made.reason === "timeout" ? "too_long" : "unreadable");
    if ((await stat(path.join(tmp, "video.mp4"))).size > room) return await remember("too_large");
    await rename(path.join(tmp, "video.mp4"), ready);
  } catch (error) {
    console.error("video conversion", { error: error instanceof Error ? error.name : "unknown" });
    await remember("not_now");
  } finally {
    if (tmp) await rm(tmp, { recursive: true, force: true });
  }
}
