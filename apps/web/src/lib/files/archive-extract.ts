import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readlinkSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { MAX_ARCHIVE_BYTES, MAX_ENTRIES, isJunkPath, safeEntryPath } from "@/lib/grades/submission-view";

/**
 * .rar and .7z submissions (S18): libarchive's `bsdtar` lists the archive first and refuses anything unsafe, then
 * extracts it into a fresh temp dir and the result is repacked as `.rosgrader/<name>.view.zip` beside the original.
 * The viewer and the checker read that zip, so every JSZip limit of submission-view still applies. Students cannot
 * name a file `.rosgrader/…`: cached names never start with a dot (`safeSegment`), so a submitted `x.rar.view.zip`
 * never stands in for our view or marker.
 *
 * bsdtar parses untrusted input: on Linux it runs inside bwrap (no network, empty environment, the archive bound
 * read-only, only the temp dir writable) under prlimit; unwrapped only outside production (macOS dev, tests).
 */

export const OTHER_ARCHIVE = /\.(rar|7z)$/i;
export const VIEW_SUFFIX = ".view.zip";
/** Per version dir: the app's own derived files (views, refusal markers); never a student's file, never checker input. */
export const VIEW_DIR = ".rosgrader";
const REFUSED_SUFFIX = ".view-refused";

export const ENCRYPTED_MESSAGE = "This archive is password-protected — download the original instead";
export const BSDTAR_MISSING_NOTE = "Install libarchive-tools to open .rar/.7z";
/** A failure that may pass later (sandbox did not start, load, a corrupt read): shown, retried after a back-off. */
export const TRANSIENT_MESSAGE = "Couldn't open this archive right now — download the original instead";

const REFUSALS = {
  encrypted: ENCRYPTED_MESSAGE,
  not_archive: "This file is not a RAR or 7z archive — download the original instead",
  unsafe_path: "This archive contains an unsafe path — download the original instead",
  links: "This archive contains links or special files, which are not opened — download the original instead",
  too_many: `This archive has too many files to open — download the original instead`,
  too_large: "This archive is too large to open — download the original instead",
  unreadable: "This archive could not be read (corrupt or unsupported) — download the original instead",
  too_slow: "This archive took too long to open — download the original instead",
} as const;
export type RefusalCode = keyof typeof REFUSALS;

export type ArchiveView =
  | { state: "ready"; viewPath: string }
  | { state: "refused"; code: RefusalCode; message: string }
  /** bsdtar (or, in production, its sandbox) is not installed: the archive stays one downloadable file. */
  | { state: "unavailable" };

export interface ArchiveTools {
  bsdtar: string;
  bwrap: string | null;
  prlimit: string | null;
}

export interface ArchiveLimits {
  maxEntries?: number;
  maxBytes?: number;
  timeoutMs?: number;
  /** Bytes the extraction may write before it is killed (default `maxBytes`). */
  maxDiskBytes?: number;
  /** How often that is measured (default 250 ms). */
  pollMs?: number;
}

const BIN_DIRS = ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"];
const TIMEOUT_MS = 60_000;
const ADDRESS_SPACE = 1024 * 1024 * 1024;
const LISTING_BUFFER = 16 * 1024 * 1024;
/** Never prompt for a password (bsdtar reads this instead of /dev/tty); not a secret, it only has to be wrong. */
const NO_PASSPHRASE = "rosgrader-no-passphrase";

/**
 * Absolute paths of bsdtar (and bwrap / prlimit); null when they cannot be used. Production requires the sandbox
 * (Linux, bwrap and prlimit): bsdtar is never run unwrapped there.
 */
export function findArchiveTools(opts: { production?: boolean; platform?: NodeJS.Platform; exists?: (p: string) => boolean } = {}): ArchiveTools | null {
  const production = opts.production ?? process.env.NODE_ENV === "production";
  const platform = opts.platform ?? process.platform;
  const exists = opts.exists ?? existsSync;
  const which = (name: string) => BIN_DIRS.map((d) => path.join(/*turbopackIgnore: true*/ d, name)).find(exists) ?? null;
  const bsdtar = which("bsdtar");
  if (!bsdtar) return null;
  const bwrap = platform === "linux" ? which("bwrap") : null;
  const prlimit = platform === "linux" ? which("prlimit") : null;
  if (production && (!bwrap || !prlimit)) return null;
  return { bsdtar, bwrap, prlimit };
}

/** Read-only system dirs for the sandbox (`/bin`, `/lib*` are symlinks into /usr on current Ubuntu). */
function rootBinds(): string[] {
  const args = ["--ro-bind", "/usr", "/usr"];
  for (const p of ["/bin", "/lib", "/lib64", "/lib32"]) {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) args.push("--symlink", readlinkSync(p), p);
    else if (st?.isDirectory()) args.push("--ro-bind", p, p);
  }
  for (const p of ["/etc/ld.so.cache", "/etc/alternatives"]) args.push("--ro-bind-try", p, p);
  return args;
}

/**
 * argv for one bsdtar run. `@SRC` / `@OUT` in `args` stand for the archive and the output dir (their bind targets in
 * the sandbox, the host paths when unwrapped).
 */
export function sandboxArgv(tools: ArchiveTools, run: { source: string; out?: string; args: string[]; fsize: number }): string[] {
  const wrapped = Boolean(tools.bwrap);
  const src = wrapped ? "/in/archive" : run.source;
  const out = wrapped ? "/out" : (run.out ?? "");
  const bsdtar = [tools.bsdtar, ...run.args.map((a) => (a === "@SRC" ? src : a === "@OUT" ? out : a))];
  return sandboxWrap(tools, { source: [run.source, "/in/archive"], out: run.out, env: { LIBARCHIVE_PASSPHRASE: NO_PASSPHRASE }, fsize: run.fsize, as: ADDRESS_SPACE }, bsdtar);
}

/**
 * Wrap one untrusted-input tool run (bsdtar here, ffmpeg in lib/files/video-convert): prlimit caps each written file
 * and the address space; bwrap gives it no network, an empty environment, the read-only system, `source` read-only at
 * its target and only `out` (at /out) writable. The argv itself is the caller's, already naming the sandbox paths.
 */
export function sandboxWrap(
  tools: { bwrap: string | null; prlimit: string | null },
  run: { source: [host: string, target: string]; out?: string; env?: Record<string, string>; fsize: number; as: number },
  argv: string[],
): string[] {
  const limits = tools.prlimit ? [tools.prlimit, `--fsize=${run.fsize}`, `--as=${run.as}`, "--"] : [];
  if (!tools.bwrap) return [...limits, ...argv];
  return [
    ...limits,
    tools.bwrap,
    "--unshare-all",
    "--unshare-user",
    "--disable-userns",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--cap-drop",
    "ALL",
    ...rootBinds(),
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--ro-bind",
    run.source[0],
    run.source[1],
    ...(run.out ? ["--bind", run.out, "/out"] : []),
    "--setenv",
    "LC_ALL",
    "C.UTF-8",
    "--setenv",
    "PATH",
    "/usr/bin:/bin",
    ...Object.entries(run.env ?? {}).flatMap(([k, v]) => ["--setenv", k, v]),
    "--chdir",
    "/",
    "--",
    ...argv,
  ];
}

/** The whole environment bsdtar (or prlimit / bwrap) starts with: none of the app's secrets. */
export const SPAWN_ENV = { LC_ALL: "C.UTF-8", PATH: "/usr/bin:/bin", LIBARCHIVE_PASSPHRASE: NO_PASSPHRASE } as unknown as NodeJS.ProcessEnv;

type RunResult = { ok: true; stdout: string; stderr: string } | { ok: false; reason: "missing" | "timeout" | "overflow" | "disk" | "failed"; stderr: string };

/** Bytes under `dir` (lstat sizes; unreadable parts count as 0 — the walk after extraction refuses them). */
async function bytesUnder(dir: string): Promise<number> {
  let total = 0;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const st = await lstat(path.join(dir, name)).catch(() => null);
    if (st?.isDirectory()) total += await bytesUnder(path.join(dir, name));
    else total += st?.size ?? 0;
  }
  return total;
}

const DISK_POLL_MS = 250;

/**
 * prlimit --fsize caps each file; the total written is watched here (the listing's sizes are the student's to
 * forge): past `diskCap` bytes in the output dir the run is killed. A SOFT cap: it is measured every `pollMs`, so a
 * run can overshoot by what bsdtar writes in one interval (each file still stops at --fsize).
 */
function runBsdtar(tools: ArchiveTools, run: { source: string; out?: string; args: string[]; fsize: number; diskCap?: number; pollMs?: number }, timeoutMs: number): Promise<RunResult> {
  const [cmd, ...args] = sandboxArgv(tools, run);
  let overDisk = false;
  return new Promise((resolve) => {
    let watch: NodeJS.Timeout | null = null;
    const child = execFile(
      cmd,
      args,
      { timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: LISTING_BUFFER, env: SPAWN_ENV, encoding: "utf8" },
      (error: Error | null, stdout: string, stderr: string) => {
        if (watch) clearInterval(watch);
        if (overDisk) return resolve({ ok: false, reason: "disk", stderr: "" });
        if (!error) return resolve({ ok: true, stdout, stderr });
        const e = error as NodeJS.ErrnoException & { killed?: boolean };
        const reason = e.code === "ENOENT" ? "missing" : e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "overflow" : e.killed ? "timeout" : "failed";
        resolve({ ok: false, reason, stderr: String(stderr ?? "").slice(0, 2000) });
      },
    );
    const { out, diskCap } = run;
    if (out && diskCap) {
      let busy = false;
      watch = setInterval(() => {
        if (busy) return;
        busy = true;
        void bytesUnder(out).then((bytes) => {
          busy = false;
          if (bytes > diskCap && !overDisk) {
            overDisk = true;
            child.kill("SIGKILL");
          }
        });
      }, run.pollMs ?? DISK_POLL_MS);
    }
  });
}

export interface ListedEntry {
  path: string;
  type: "file" | "dir" | "symlink" | "hardlink" | "other";
  size: number;
}

// `-tv --numeric-owner` under LC_ALL=C.UTF-8 (C dates, UTF-8 names): mode, links, uid, gid, size, "%b %e %H:%M" or "%b %e  %Y", name[ -> target | link to target]
const VERBOSE_LINE = /^(\S)\S{9}\S*\s+\d+\s+\d+\s+\d+\s+(\d+)\s+[A-Z][a-z]{2}\s+\d{1,2}\s+(?:\d{1,2}:\d{2}|\d{4}) (.*)$/;

/**
 * Pair `bsdtar -tf` (exact names) with `bsdtar -tv` (types, sizes) line by line. Null when they do not line up,
 * so nothing is guessed from an odd listing.
 */
export function parseListing(names: string, verbose: string): ListedEntry[] | null {
  const n = names.split("\n").filter((l, i, a) => l !== "" || i < a.length - 1);
  const v = verbose.split("\n").filter((l, i, a) => l !== "" || i < a.length - 1);
  if (n.length !== v.length) return null;
  const out: ListedEntry[] = [];
  for (const [i, name] of n.entries()) {
    const m = VERBOSE_LINE.exec(v[i]);
    if (!m || !m[3].startsWith(name)) return null;
    const rest = m[3].slice(name.length);
    const type: ListedEntry["type"] = rest.startsWith(" link to ") ? "hardlink" : m[1] === "-" && rest === "" ? "file" : m[1] === "d" && rest === "" ? "dir" : m[1] === "l" ? "symlink" : "other";
    out.push({ path: name, type, size: Number(m[2]) });
  }
  return out;
}

const RAR4 = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]);
const RAR5 = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]);
const SEVEN_Z = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);
const AES_CODER = Buffer.from([0x06, 0xf1, 0x07, 0x01]);
const MAX_BLOCKS = 100_000;

type Fd = { read(pos: number, len: number): Promise<Buffer>; size: number };

/** RAR 4 blocks: main header MHD_PASSWORD (encrypted headers) or a file header's FHD_PASSWORD. */
async function rar4Encrypted(fd: Fd): Promise<boolean> {
  let pos = RAR4.length;
  for (let i = 0; i < MAX_BLOCKS && pos + 7 <= fd.size; i++) {
    const h = await fd.read(pos, 36);
    const type = h[2];
    const flags = h.readUInt16LE(3);
    const headSize = h.readUInt16LE(5);
    if (headSize < 7) return false;
    if ((type === 0x73 && flags & 0x80) || (type === 0x74 && flags & 0x04)) return true;
    if (type === 0x7b) return false;
    let add = flags & 0x8000 && h.length >= 11 ? h.readUInt32LE(7) : 0;
    if (type === 0x74 && flags & 0x100 && h.length >= 36) add += h.readUInt32LE(32) * 2 ** 32;
    pos += headSize + add;
  }
  return false;
}

function vint(b: Buffer, at: number): [number, number] {
  let v = 0;
  for (let i = 0; i < 10 && at + i < b.length; i++) {
    v += (b[at + i] & 0x7f) * 2 ** (7 * i);
    if (!(b[at + i] & 0x80)) return [v, at + i + 1];
  }
  return [NaN, b.length];
}

/** RAR 5 blocks: an archive encryption header (type 4), or an encryption record in a file / service header. */
async function rar5Encrypted(fd: Fd): Promise<boolean> {
  let pos = RAR5.length;
  for (let i = 0; i < MAX_BLOCKS && pos + 5 <= fd.size; i++) {
    const [size, body] = vint(await fd.read(pos + 4, 3), 0);
    if (!Number.isFinite(size) || size <= 0) return false;
    const start = pos + 4 + body;
    const h = await fd.read(start, Math.min(size, 64 * 1024));
    const [type, afterType] = vint(h, 0);
    const [flags, afterFlags] = vint(h, afterType);
    let at = afterFlags;
    let extra = 0;
    let data = 0;
    if (flags & 1) [extra, at] = vint(h, at);
    if (flags & 2) [data, at] = vint(h, at);
    if (type === 4) return true;
    if (type === 5 || ![type, flags, extra, data].every(Number.isFinite)) return false;
    if ((type === 2 || type === 3) && extra > 0 && extra <= h.length) {
      for (let r = h.length - extra; r < h.length; ) {
        const [recSize, afterSize] = vint(h, r);
        const [recType] = vint(h, afterSize);
        if (recType === 1) return true;
        if (!Number.isFinite(recSize) || recSize <= 0) break;
        r = afterSize + recSize;
      }
    }
    pos = start + size + data;
  }
  return false;
}

/** 7z: the next header (plain, or the coder list of an encoded header) names the AES coder. */
async function sevenZEncrypted(fd: Fd): Promise<boolean> {
  const sig = await fd.read(0, 32);
  if (sig.length < 32) return false;
  const offset = Number(sig.readBigUInt64LE(12));
  const size = Number(sig.readBigUInt64LE(20));
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || 32 + offset >= fd.size) return false;
  return (await fd.read(32 + offset, Math.min(size, 1024 * 1024))).includes(AES_CODER);
}

function formatOf(head: Buffer): "rar4" | "rar5" | "7z" | null {
  if (head.subarray(0, RAR5.length).equals(RAR5)) return "rar5";
  if (head.subarray(0, RAR4.length).equals(RAR4)) return "rar4";
  if (head.subarray(0, SEVEN_Z.length).equals(SEVEN_Z)) return "7z";
  return null;
}

async function withFd<T>(file: string, fn: (fd: Fd, head: Buffer) => Promise<T>): Promise<T> {
  const handle = await open(file, "r");
  try {
    const size = (await handle.stat()).size;
    const read = async (pos: number, len: number) => {
      const buf = Buffer.alloc(Math.max(0, Math.min(len, size - pos)));
      if (buf.length) await handle.read(buf, 0, buf.length, pos);
      return buf;
    };
    return await fn({ read, size }, await read(0, 8));
  } finally {
    await handle.close();
  }
}

/** libarchive lists (and some versions extract) encrypted RAR entries without an error: the headers say so. */
export function hasEncryptedHeaders(file: string): Promise<boolean> {
  return withFd(file, async (fd, head) => {
    const format = formatOf(head);
    if (format === "rar4") return rar4Encrypted(fd);
    if (format === "rar5") return rar5Encrypted(fd);
    if (format === "7z") return sevenZEncrypted(fd);
    return false;
  });
}

const derived = (file: string, suffix: string) => path.join(path.dirname(file), VIEW_DIR, `${path.basename(file)}${suffix}`);
const viewPathOf = (file: string) => derived(file, VIEW_SUFFIX);
const refusedPathOf = (file: string) => derived(file, REFUSED_SUFFIX);

/**
 * Refusals that depend only on the file are remembered on disk; the others (`too_slow` under load, `unreadable` — also
 * a sandbox that did not start) are shown as transient and retried after `BACKOFF_MS`.
 */
const PERSISTENT: ReadonlySet<RefusalCode> = new Set(["encrypted", "not_archive", "unsafe_path", "links", "too_many", "too_large"]);
const BACKOFF_MS = 5 * 60_000;
const backoff = new Map<string, { code: RefusalCode; until: number }>();

function refusal(code: RefusalCode): ArchiveView {
  return { state: "refused", code, message: PERSISTENT.has(code) ? REFUSALS[code] : TRANSIENT_MESSAGE };
}

/** Final for this version: a view to read, or a refusal that depends only on the file. */
export const archiveSettled = (view: ArchiveView): boolean => view.state === "ready" || (view.state === "refused" && PERSISTENT.has(view.code));

function backingOff(file: string, now: number): { code: RefusalCode; until: number } | null {
  const b = backoff.get(file);
  if (b && b.until > now) return b;
  if (b) backoff.delete(file);
  return null;
}

/** What is already known about this archive (its view zip or a remembered refusal), without running anything. */
export async function archiveViewState(file: { path: string }): Promise<ArchiveView | null> {
  const viewPath = viewPathOf(file.path);
  if ((await stat(viewPath).catch(() => null))?.isFile()) return { state: "ready", viewPath };
  const code = (await readFile(refusedPathOf(file.path), "utf8").catch(() => "")).trim();
  return code in REFUSALS ? refusal(code as RefusalCode) : null;
}

class Refused extends Error {
  constructor(readonly code: RefusalCode) {
    super(code);
  }
}

/** bsdtar (or bwrap / prlimit) vanished between `findArchiveTools` and the run. */
class ToolsMissing extends Error {}

/** Every regular file under `root` (relative "/" paths), refusing links and special files; bounded. */
async function walk(root: string, limits: Required<ArchiveLimits>): Promise<{ rel: string; abs: string }[]> {
  const out: { rel: string; abs: string }[] = [];
  let bytes = 0;
  const visit = async (dir: string): Promise<void> => {
    // modes come from the archive (a 000 folder would stop the walk and the clean-up): owner-only rights first
    await chmod(dir, 0o700);
    for (const name of await readdir(dir)) {
      const abs = path.join(dir, name);
      const st = await lstat(abs);
      if (st.isDirectory()) {
        await visit(abs);
        continue;
      }
      if (!st.isFile() || st.nlink > 1) throw new Refused("links");
      await chmod(abs, 0o600);
      const rel = safeEntryPath(path.relative(root, abs).split(path.sep).join("/"));
      if (!rel) throw new Refused("unsafe_path");
      bytes += st.size;
      if (bytes > limits.maxBytes) throw new Refused("too_large");
      if (out.length >= limits.maxEntries) throw new Refused("too_many");
      if (!isJunkPath(rel)) out.push({ rel, abs });
    }
  };
  await visit(root);
  return out;
}

function checkListing(entries: ListedEntry[], limits: Required<ArchiveLimits>): void {
  if (entries.length > limits.maxEntries) throw new Refused("too_many");
  if (entries.some((e) => !safeEntryPath(e.path))) throw new Refused("unsafe_path");
  if (entries.some((e) => e.type !== "file" && e.type !== "dir")) throw new Refused("links");
  if (entries.reduce((s, e) => s + e.size, 0) > limits.maxBytes) throw new Refused("too_large");
}

/**
 * libarchive's own encryption errors, as bsdtar prints them: `bsdtar: [<entry>: ]<message>` with the message last on
 * the line. Anchored there, so an entry merely *named* `password.py` or `x: Incorrect passphrase` never matches.
 */
const ENCRYPTION_ERRORS =
  /(?:^bsdtar: |: )(?:Encrypted file is unsupported|The (?:archive header|file content) is encrypted, but currently not supported|Passphrase required for this entry|Incorrect passphrase|RAR encryption support unavailable|Encryption is not supported|Decryption is unsupported)\.?$/m;

export function stderrSaysEncrypted(stderr: string): boolean {
  return ENCRYPTION_ERRORS.test(stderr);
}

function failed(r: Extract<RunResult, { ok: false }>, archive: string, stage: string): Refused | "missing" {
  if (r.reason === "missing") return "missing";
  if (stderrSaysEncrypted(r.stderr)) return new Refused("encrypted");
  // a sandbox that does not start (AppArmor, user namespaces, /proc) would otherwise stay invisible
  console.error("archive view: bsdtar failed", { archive, stage, reason: r.reason, stderr: r.stderr.slice(0, 500) });
  return new Refused(r.reason === "timeout" ? "too_slow" : r.reason === "overflow" ? "too_many" : r.reason === "disk" ? "too_large" : "unreadable");
}

const STALE_TMP_MS = 60 * 60_000;

/**
 * Temp dirs (extractions, checker inputs, video conversions) left by a crash or a killed server; normal runs clean up after themselves.
 * Also run by the daily cleanup (lib/retention), which passes `measure` to count the bytes freed.
 */
export async function sweepStaleTmp(
  tmpRoot: string,
  now = Date.now(),
  measure?: (dir: string) => Promise<number>,
): Promise<{ removed: number; bytes: number }> {
  let removed = 0;
  let bytes = 0;
  for (const name of await readdir(tmpRoot).catch(() => [] as string[])) {
    if (!/^(archive|checker|media)-/.test(name)) continue;
    const p = path.join(tmpRoot, name);
    const st = await lstat(p).catch(() => null);
    if (st?.isDirectory() && now - st.mtimeMs > STALE_TMP_MS) {
      if (measure) bytes += await measure(p);
      await forceRemove(p);
      removed += 1;
    }
  }
  return { removed, bytes };
}

/** rm -rf, after giving the owner rights back (extracted modes may be 000). */
async function forceRemove(dir: string): Promise<void> {
  const grant = async (p: string): Promise<void> => {
    const st = await lstat(p).catch(() => null);
    if (!st?.isDirectory()) return;
    await chmod(p, 0o700).catch(() => undefined);
    for (const n of await readdir(p).catch(() => [] as string[])) await grant(path.join(p, n));
  };
  await grant(dir);
  await rm(dir, { recursive: true, force: true });
}

/** One extraction at a time on the server (each is up to 200 MB in memory for the repack), one per file. */
let queue: Promise<unknown> = Promise.resolve();
const preparing = new Map<string, Promise<ArchiveView>>();

/**
 * Turn a cached .rar / .7z into `.rosgrader/<file>.view.zip` (once; deterministic refusals are remembered beside it,
 * transient ones back off for a few minutes).
 */
export async function prepareArchiveView(
  file: { name: string; path: string },
  opts: { dataDir: string; tools: ArchiveTools | null; limits?: ArchiveLimits; now?: number },
): Promise<ArchiveView> {
  const known = await archiveViewState(file);
  if (known) return known;
  if (!opts.tools) return { state: "unavailable" };
  const now = opts.now ?? Date.now();
  const waiting = backingOff(file.path, now);
  if (waiting) return refusal(waiting.code);
  const running = preparing.get(file.path);
  if (running) return running;
  const tools = opts.tools;
  const job = queue.then(() => extractAndRepack(file, opts.dataDir, tools, opts.limits, now));
  queue = job.catch(() => undefined);
  preparing.set(file.path, job);
  try {
    return await job;
  } finally {
    preparing.delete(file.path);
  }
}

async function extractAndRepack(file: { name: string; path: string }, dataDir: string, tools: ArchiveTools, opts: ArchiveLimits | undefined, now: number): Promise<ArchiveView> {
  const known = await archiveViewState(file);
  if (known) return known;
  const maxBytes = opts?.maxBytes ?? MAX_ARCHIVE_BYTES;
  const limits: Required<ArchiveLimits> = { maxEntries: MAX_ENTRIES, maxBytes, timeoutMs: TIMEOUT_MS, maxDiskBytes: maxBytes, pollMs: DISK_POLL_MS, ...opts };
  const remember = async (code: RefusalCode) => {
    if (!PERSISTENT.has(code)) {
      backoff.set(file.path, { code, until: now + BACKOFF_MS });
      return refusal(code);
    }
    try {
      await mkdir(path.dirname(refusedPathOf(file.path)), { recursive: true, mode: 0o700 });
      await writeFile(refusedPathOf(file.path), code, { mode: 0o600 });
    } catch (error) {
      // full disk, no rights: not remembered on disk, so back off in memory instead of re-extracting on every open
      console.error("archive view: refusal not saved", { archive: file.name, code, error: (error as NodeJS.ErrnoException).code ?? "unknown" });
      backoff.set(file.path, { code, until: now + BACKOFF_MS });
    }
    return refusal(code);
  };
  const run = async (stage: string, r: { out?: string; args: string[]; diskCap?: number }) => {
    const result = await runBsdtar(tools, { source: file.path, fsize: limits.maxBytes, pollMs: limits.pollMs, ...r }, limits.timeoutMs);
    if (result.ok) return result;
    const f = failed(result, file.name, stage);
    throw f === "missing" ? new ToolsMissing() : f;
  };

  let tmp: string | null = null;
  try {
    // `.rosgrader` is ours; anything else there (it cannot come from a student's file name) is never worked around
    const own = await lstat(path.join(path.dirname(file.path), VIEW_DIR)).catch(() => null);
    if (own && !own.isDirectory()) {
      console.error("archive view: .rosgrader is not a directory", { archive: file.name });
      return remember("unreadable");
    }
    const st = await stat(file.path);
    if (st.size > limits.maxBytes) throw new Refused("too_large");
    const format = await withFd(file.path, async (_fd, head) => formatOf(head));
    if (!format) throw new Refused("not_archive");
    if (await hasEncryptedHeaders(file.path)) throw new Refused("encrypted");

    const names = await run("list", { args: ["-tf", "@SRC"] });
    const verbose = await run("list", { args: ["-tv", "--numeric-owner", "-f", "@SRC"] });
    if (stderrSaysEncrypted(names.stderr) || stderrSaysEncrypted(verbose.stderr)) throw new Refused("encrypted");
    const listed = parseListing(names.stdout, verbose.stdout);
    if (!listed) {
      console.error("archive view: listing not understood", { archive: file.name });
      throw new Refused("unreadable");
    }
    checkListing(listed, limits);

    const tmpRoot = path.join(dataDir, "tmp");
    await mkdir(tmpRoot, { recursive: true, mode: 0o700 });
    await sweepStaleTmp(tmpRoot);
    tmp = await mkdtemp(path.join(tmpRoot, "archive-"));
    const x = await run("extract", {
      out: tmp,
      args: ["-x", "--no-same-owner", "--no-same-permissions", "--no-xattrs", "--no-acls", "--no-fflags", "-f", "@SRC", "-C", "@OUT"],
      diskCap: limits.maxDiskBytes,
    });
    if (stderrSaysEncrypted(x.stderr)) throw new Refused("encrypted");

    // the listing is the student's to forge: the real files decide
    const zip = new JSZip();
    for (const f of await walk(tmp, limits)) zip.file(f.rel, await readFile(f.abs));
    const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
    const viewPath = viewPathOf(file.path);
    await mkdir(path.dirname(viewPath), { recursive: true, mode: 0o700 });
    const partial = `${viewPath}.${randomBytes(6).toString("hex")}.part`;
    await writeFile(partial, bytes, { mode: 0o600 });
    await rename(partial, viewPath);
    return { state: "ready", viewPath };
  } catch (error) {
    if (error instanceof ToolsMissing) return { state: "unavailable" };
    if (error instanceof Refused) return remember(error.code);
    // anything else (a header scan or the walk tripping over odd input): shown as transient, retried later
    console.error("archive view", { archive: file.name, error: error instanceof Error ? error.name : "unknown" });
    return remember("unreadable");
  } finally {
    if (tmp) await forceRemove(tmp);
  }
}

export interface ViewSource {
  /** The files as the viewer reads them: a ready .rar / .7z is replaced by its view zip. */
  source: { files: { name: string; path: string; zip?: boolean }[] };
  /** Refusals to show above the tree (`<file>: <message>`). */
  notes: string[];
  /** Archives with neither a view nor a refusal yet (the open-time download prepares them). */
  pending: { name: string; path: string }[];
  /** An archive cannot be opened because bsdtar is missing (admins are told what to install). */
  unavailable: boolean;
  /** An archive failed in a way that may pass later and is backing off (nothing to analyse on it yet). */
  transient: boolean;
}

/** The cached submission as the viewer should read it (nothing is extracted here). */
export async function viewSource(files: { name: string; path: string }[], tools: ArchiveTools | null, now = Date.now()): Promise<ViewSource> {
  const out: ViewSource = { source: { files: [] }, notes: [], pending: [], unavailable: false, transient: false };
  for (const f of files) {
    if (!OTHER_ARCHIVE.test(f.name)) {
      out.source.files.push(f);
      continue;
    }
    const known = await archiveViewState(f);
    if (known?.state === "ready") {
      out.source.files.push({ name: f.name, path: known.viewPath, zip: true });
      continue;
    }
    out.source.files.push({ name: f.name, path: f.path, zip: false });
    if (known?.state === "refused") out.notes.push(`${f.name}: ${known.message}`);
    else if (tools && backingOff(f.path, now)) {
      out.notes.push(`${f.name}: ${TRANSIENT_MESSAGE}`);
      out.transient = true;
    }
    else if (tools) out.pending.push(f);
    else out.unavailable = true;
  }
  return out;
}
