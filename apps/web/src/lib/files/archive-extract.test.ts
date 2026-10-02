import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearSubmissionCache, listSubmission } from "@/lib/grades/submission-view";
import {
  ENCRYPTED_MESSAGE,
  archiveViewState,
  findArchiveTools,
  hasEncryptedHeaders,
  parseListing,
  prepareArchiveView,
  sandboxArgv,
  viewSource,
} from "./archive-extract";

const FIXTURES = path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures");
const tools = findArchiveTools({ production: false });
const needsBsdtar = tools ? "" : " — SKIPPED: bsdtar (libarchive-tools) is not installed here";

let dataDir: string;
let dir: string;
beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), "rg-arc-"));
  dir = path.join(dataDir, "submissions", "1", "900", "v1");
  clearSubmissionCache();
  mkdirSync(dir, { recursive: true });
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

/** Copy a fixture into the submission cache as a student's file. */
function cache(fixture: string, name = fixture) {
  const p = path.join(dir, name);
  copyFileSync(path.join(FIXTURES, fixture), p);
  return { name, path: p };
}

describe("bsdtar listings", () => {
  const tv = (lines: string[]) => lines.join("\n") + "\n";
  it("classifies files, folders, links and special files, and pairs names with the plain listing", () => {
    const names = ["pkg/", "pkg/a.py", "pkg/l", "pkg/h", "pkg/dev", "pkg/odd name -> x.py"];
    const verbose = tv([
      "drwxr-xr-x  0 0      0           0 Oct  3 00:58 pkg/",
      "-rw-r--r--  0 0      0          29 Oct  3  2025 pkg/a.py",
      "lrwxr-xr-x  0 0      0           0 Oct  3 00:58 pkg/l -> a.py",
      "-rw-r--r--  0 0      0           0 Oct  3 00:58 pkg/h link to pkg/a.py",
      "crw-r--r--  0 0      0           0 Oct  3 00:58 pkg/dev",
      "-rw-r--r--  0 0      0           5 Oct  3 00:58 pkg/odd name -> x.py",
    ]);
    expect(parseListing(tv(names), verbose)).toEqual([
      { path: "pkg/", type: "dir", size: 0 },
      { path: "pkg/a.py", type: "file", size: 29 },
      { path: "pkg/l", type: "symlink", size: 0 },
      { path: "pkg/h", type: "hardlink", size: 0 },
      { path: "pkg/dev", type: "other", size: 0 },
      // a file name that merely looks like a link is still a file (the plain listing has the whole name)
      { path: "pkg/odd name -> x.py", type: "file", size: 5 },
    ]);
  });

  it("refuses to guess when the two listings do not line up", () => {
    expect(parseListing("a\nb\n", "-rw-r--r--  0 0 0 1 Oct  3 00:58 a\n")).toBeNull();
    expect(parseListing("a\n", "garbage line\n")).toBeNull();
  });
});

describe("password-protected archives (libarchive lists them without complaint)", () => {
  it("finds the RAR 4 encryption flag, and leaves plain archives alone", async () => {
    expect(await hasEncryptedHeaders(path.join(FIXTURES, "encrypted.rar"))).toBe(true);
    expect(await hasEncryptedHeaders(path.join(FIXTURES, "ok.rar"))).toBe(false);
    expect(await hasEncryptedHeaders(path.join(FIXTURES, "ok.7z"))).toBe(false);
  });

  it("finds RAR 5 header encryption and the 7z AES coder", async () => {
    // RAR 5: signature, then an archive-encryption header (type 4); the CRC is not checked by the scan
    const rar5 = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00, 0, 0, 0, 0, 0x03, 0x04, 0x00, 0x00]);
    const p5 = path.join(dataDir, "enc5.rar");
    writeFileSync(p5, rar5);
    expect(await hasEncryptedHeaders(p5)).toBe(true);
    // 7z: signature header pointing at a next header that names the AES-256 + SHA-256 coder (06 F1 07 01)
    const header = Buffer.from([0x01, 0x04, 0x06, 0x00, 0x01, 0x0b, 0x01, 0x00, 0x01, 0x24, 0x06, 0xf1, 0x07, 0x01, 0x00]);
    const sig = Buffer.alloc(32);
    Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00, 0x04]).copy(sig);
    sig.writeBigUInt64LE(BigInt(0), 12);
    sig.writeBigUInt64LE(BigInt(header.length), 20);
    const p7 = path.join(dataDir, "enc.7z");
    writeFileSync(p7, Buffer.concat([sig, header]));
    expect(await hasEncryptedHeaders(p7)).toBe(true);
  });
});

describe("where bsdtar may run", () => {
  it("never runs unwrapped in production: no bwrap or prlimit there means no tools at all", () => {
    const has = (names: string[]) => (p: string) => names.some((n) => p.endsWith(`/${n}`));
    expect(findArchiveTools({ production: true, platform: "linux", exists: has(["bsdtar"]) })).toBeNull();
    expect(findArchiveTools({ production: true, platform: "linux", exists: has(["bsdtar", "bwrap", "prlimit"]) })).toMatchObject({ bsdtar: "/usr/bin/bsdtar", bwrap: "/usr/bin/bwrap", prlimit: "/usr/bin/prlimit" });
    expect(findArchiveTools({ production: true, platform: "darwin", exists: has(["bsdtar", "prlimit"]) })).toBeNull();
    expect(findArchiveTools({ production: false, platform: "darwin", exists: has(["bsdtar"]) })).toEqual({ bsdtar: "/usr/bin/bsdtar", bwrap: null, prlimit: null });
    expect(findArchiveTools({ production: false, exists: () => false })).toBeNull();
  });

  it("inside bwrap: no network, empty environment, the source read-only, only the fresh temp dir writable, a file-size cap", () => {
    const argv = sandboxArgv(
      { bsdtar: "/usr/bin/bsdtar", bwrap: "/usr/bin/bwrap", prlimit: "/usr/bin/prlimit" },
      { source: "/data/submissions/1/2/v/a.rar", out: "/data/tmp/x1", args: ["-x", "-f", "@SRC", "-C", "@OUT"], fsize: 1000 },
    );
    expect(argv.slice(0, 4)).toEqual(["/usr/bin/prlimit", "--fsize=1000", expect.stringMatching(/^--as=\d+$/), "--"]);
    expect(argv[4]).toBe("/usr/bin/bwrap");
    for (const flag of ["--unshare-all", "--clearenv", "--die-with-parent", "--new-session"]) expect(argv).toContain(flag);
    const pairs = (flag: string) => argv.flatMap((a, i) => (a === flag ? [`${argv[i + 1]} ${argv[i + 2]}`] : []));
    expect(pairs("--ro-bind")).toContain("/data/submissions/1/2/v/a.rar /in/archive");
    expect(pairs("--bind")).toEqual(["/data/tmp/x1 /out"]);
    expect(argv.slice(argv.indexOf("--") + 1).slice(-6)).toEqual(["/usr/bin/bsdtar", "-x", "-f", "/in/archive", "-C", "/out"]);
    // unwrapped (development only): the host paths, the same bsdtar arguments
    const plain = sandboxArgv({ bsdtar: "/usr/bin/bsdtar", bwrap: null, prlimit: null }, { source: "/s/a.rar", out: "/o", args: ["-x", "-f", "@SRC", "-C", "@OUT"], fsize: 1000 });
    expect(plain).toEqual(["/usr/bin/bsdtar", "-x", "-f", "/s/a.rar", "-C", "/o"]);
  });
});

describe(`.rar / .7z → .view.zip${needsBsdtar}`, () => {
  it.skipIf(!tools)("repacks a .rar and a .7z into zips the viewer reads, next to the originals", async () => {
    const rar = cache("ok.rar", "ias0220_900001.rar");
    const r = await prepareArchiveView(rar, { dataDir, tools });
    expect(r).toEqual({ state: "ready", viewPath: `${rar.path}.view.zip` });
    const zip = await JSZip.loadAsync(readFileSync(`${rar.path}.view.zip`));
    expect(Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort()).toEqual(["ias0220_900001/ias0220_900001/walker.py", "ias0220_900001/package.xml"]);
    const seven = cache("ok.7z", "pkg.7z");
    expect(await prepareArchiveView(seven, { dataDir, tools })).toMatchObject({ state: "ready" });
    const view = await viewSource([rar, seven], tools);
    expect(view.pending).toEqual([]);
    expect((await listSubmission(view.source)).map((e) => e.path)).toEqual([
      "ias0220_900001.rar/ias0220_900001/ias0220_900001/walker.py",
      "ias0220_900001.rar/ias0220_900001/package.xml",
      "pkg.7z/pkg_900002/pkg_900002/node.py",
      "pkg.7z/pkg_900002/setup.py",
    ]);
    // the temp extraction dirs are gone
    expect(existsSync(path.join(dataDir, "tmp")) ? readdirSync(path.join(dataDir, "tmp")) : []).toEqual([]);
  });

  const refusals: [string, string, RegExp, { maxEntries?: number; maxBytes?: number }?][] = [
    ["zip-slip", "slip.rar", /unsafe path/],
    ["a symlink (.rar)", "symlink.rar", /links or special files/],
    ["a symlink (.7z)", "symlink.7z", /links or special files/],
    ["too many entries", "ok.rar", /too many files/, { maxEntries: 2 }],
    ["too many bytes", "ok.rar", /too large/, { maxBytes: 50 }],
  ];
  for (const [what, fixture, message, limits] of refusals) {
    it.skipIf(!tools)(`refuses ${what} before extracting anything, and remembers it`, async () => {
      const f = cache(fixture);
      const r = await prepareArchiveView(f, { dataDir, tools, limits });
      expect(r).toMatchObject({ state: "refused", message: expect.stringMatching(message) });
      expect((r as { message: string }).message).toMatch(/download the original instead/);
      expect(existsSync(`${f.path}.view.zip`)).toBe(false);
      expect(existsSync(path.join(dataDir, "escape.py")) || existsSync(path.join(dir, "..", "escape.py"))).toBe(false);
      // later opens read the remembered refusal without running bsdtar again
      expect(await archiveViewState(f)).toMatchObject({ state: "refused", message: expect.stringMatching(message) });
    });
  }

  it.skipIf(!tools)("refuses a password-protected archive with its own message", async () => {
    const f = cache("encrypted.rar");
    expect(await prepareArchiveView(f, { dataDir, tools })).toEqual({ state: "refused", code: "encrypted", message: ENCRYPTED_MESSAGE });
    expect(ENCRYPTED_MESSAGE).toBe("This archive is password-protected — download the original instead");
  });

  it.skipIf(!tools)("keeps non-ASCII (Estonian) file names", async () => {
    const f = cache("unicode.7z");
    expect(await prepareArchiveView(f, { dataDir, tools })).toMatchObject({ state: "ready" });
    expect((await listSubmission((await viewSource([f], tools)).source)).map((e) => e.path.normalize("NFC"))).toEqual(["sõlm/jälg_ü.py"]);
  });

  it.skipIf(!tools)("does not remember a refusal that may pass next time (too slow under load)", async () => {
    const f = cache("ok.rar");
    expect(await prepareArchiveView(f, { dataDir, tools, limits: { timeoutMs: 1 } })).toMatchObject({ state: "refused", code: "too_slow" });
    expect(await archiveViewState(f)).toBeNull();
    expect(await prepareArchiveView(f, { dataDir, tools })).toMatchObject({ state: "ready" });
  });

  it.skipIf(!tools)("opens one archive once when two requests ask at the same time", async () => {
    const f = cache("ok.rar");
    const [a, b] = await Promise.all([prepareArchiveView(f, { dataDir, tools }), prepareArchiveView(f, { dataDir, tools })]);
    expect(a).toEqual(b);
    expect(readdirSync(dir).sort()).toEqual(["ok.rar", "ok.rar.view.zip"]);
  });

  it("never takes (or overwrites) a student's own file named like the view or the marker", async () => {
    const f = cache("ok.rar");
    writeFileSync(`${f.path}.view.zip`, "the student's own file");
    expect(await prepareArchiveView(f, { dataDir, tools, siblings: ["ok.rar", "OK.RAR.view.zip"] })).toMatchObject({ state: "refused", code: "unreadable" });
    expect(readFileSync(`${f.path}.view.zip`, "utf8")).toBe("the student's own file");
  });

  it.skipIf(!tools)("refuses a file that is not really a RAR or 7z archive", async () => {
    const f = { name: "renamed.rar", path: path.join(dir, "renamed.rar") };
    writeFileSync(f.path, "PK\u0003\u0004 not a rar");
    expect(await prepareArchiveView(f, { dataDir, tools })).toMatchObject({ state: "refused", code: "not_archive" });
  });
});

describe("without bsdtar", () => {
  it("leaves the archive as one downloadable file, remembers nothing, and tells admins what to install", async () => {
    const f = cache("ok.rar");
    expect(await prepareArchiveView(f, { dataDir, tools: null })).toEqual({ state: "unavailable" });
    expect(readdirSync(dir)).toEqual(["ok.rar"]);
    const view = await viewSource([f], null);
    expect(view.source.files).toEqual([{ name: "ok.rar", path: f.path, zip: false }]);
    expect(view.unavailable).toBe(true);
    expect(view.pending).toEqual([]);
    expect(await listSubmission(view.source)).toEqual([{ path: "ok.rar", size: expect.any(Number), kind: "binary" }]);
  });

  it("a cached view or refusal is still used", async () => {
    const f = cache("ok.rar");
    writeFileSync(`${f.path}.view-refused`, "encrypted");
    expect(await viewSource([f], null)).toMatchObject({ notes: [`ok.rar: ${ENCRYPTED_MESSAGE}`], unavailable: false });
  });
});
